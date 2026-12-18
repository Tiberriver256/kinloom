import {
  buildDonationPlatformUrl,
  DONATION_PLATFORM_REGISTRY,
  type DonationPlatformId,
  isDonationPlatformId,
  isOpenFinanceCostCadence,
  isOpenFinanceCostCategory,
  isOpenFinanceCurrency,
  isOpenFinanceIsoDate,
  type OpenFinanceAdminConfigResponse,
  type OpenFinanceConfig,
  type OpenFinanceCostCadence,
  type OpenFinanceCostCategory,
  type OpenFinanceCostItem,
  type OpenFinanceCurrency,
  type OpenFinanceFundingGoal,
  type OpenFinanceFundingGoalSummary,
  type OpenFinancePlatformConfig,
  type OpenFinancePublicCostItem,
  type OpenFinancePublicPlatform,
  type OpenFinancePublicSummary,
  type OpenFinanceVisibility,
  validateDonationPlatformUrl,
  validateReceiptHttpsUrl,
} from '@kinloom/core/open-finance';

export {
  type AllowlistedDonationUrl as UiAllowlistedDonationUrl,
  buildDonationPlatformUrl as buildUiDonationPlatformUrl,
  buildOpenFinancePublicSummary as buildUiOpenFinanceSummaryFromConfig,
  computeFundingGoalSummary as computeUiFundingGoalSummary,
  computeOpenFinanceTotals as computeUiOpenFinanceTotals,
  DONATION_PLATFORM_IDS as UI_DONATION_PLATFORM_IDS,
  DONATION_PLATFORM_REGISTRY as UI_DONATION_PLATFORM_REGISTRY,
  type DonationPlatformId as UiDonationPlatformId,
  type DonationPlatformSpec as UiDonationPlatformSpec,
  type DonationUrlValidationResult as UiDonationUrlValidationResult,
  formatCurrencyCents as formatUiCurrencyCents,
  isDonationPlatformId as isUiDonationPlatformId,
  isOpenFinanceCostCadence as isUiOpenFinanceCostCadence,
  isOpenFinanceCostCategory as isUiOpenFinanceCostCategory,
  isOpenFinanceCurrency as isUiOpenFinanceCurrency,
  isOpenFinanceIsoDate,
  OPEN_FINANCE_COST_CADENCES as UI_OPEN_FINANCE_COST_CADENCES,
  OPEN_FINANCE_COST_CATEGORIES as UI_OPEN_FINANCE_COST_CATEGORIES,
  OPEN_FINANCE_CURRENCIES as UI_OPEN_FINANCE_CURRENCIES,
  OPEN_FINANCE_PLUGIN_ID as OPEN_FINANCE_SERVER_PLUGIN_ID,
  type OpenFinanceAdminConfigResponse as UiOpenFinanceAdminConfigPayload,
  type OpenFinanceConfig as UiOpenFinanceConfig,
  type OpenFinanceCostCadence as UiOpenFinanceCostCadence,
  type OpenFinanceCostCategory as UiOpenFinanceCostCategory,
  type OpenFinanceCostItem as UiOpenFinanceCostItem,
  type OpenFinanceCostTotals as UiOpenFinanceCostTotals,
  type OpenFinanceCurrency as UiOpenFinanceCurrency,
  type OpenFinanceFundingGoal as UiOpenFinanceFundingGoal,
  type OpenFinanceFundingGoalSummary as UiOpenFinanceFundingGoalSummary,
  type OpenFinancePlatformConfig as UiOpenFinancePlatformConfig,
  type OpenFinancePublicCostItem as UiOpenFinancePublicCostItem,
  type OpenFinancePublicPlatform as UiOpenFinancePublicPlatform,
  type OpenFinancePublicSummary as UiOpenFinancePublicSummary,
  type OpenFinanceVisibility as UiOpenFinanceVisibility,
  type ReceiptHttpsUrlValidationResult as UiReceiptHttpsUrlValidationResult,
  validateDonationPlatformUrl as validateUiDonationPlatformUrl,
  validateReceiptHttpsUrl as validateUiReceiptHttpsUrl,
} from '@kinloom/core/open-finance';

export const DEFAULT_OPEN_FINANCE_ROUTE = '/support';

export interface UiOpenFinancePlatformInput {
  readonly platform: DonationPlatformId;
  readonly url?: string | undefined;
  readonly handle?: string | undefined;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
  readonly enabled?: boolean | undefined;
}

export interface UiOpenFinanceConfigInput {
  readonly page_title?: string;
  readonly nav_label?: string;
  readonly supporter_message?: string;
  readonly currency?: OpenFinanceCurrency;
  readonly visibility?: Partial<OpenFinanceVisibility>;
  readonly primary_platform?: DonationPlatformId | null;
  readonly platforms?: readonly UiOpenFinancePlatformInput[];
  readonly cost_items?: readonly OpenFinanceCostItem[];
  readonly funding_goal?: OpenFinanceFundingGoal | null;
}

const DECIMAL_MONEY_RE = /^\d+(?:\.\d{1,2})?$/;
const MAX_AMOUNT_CENTS = 100_000_000;

export function formatCentsToDecimalInput(cents: number): string {
  const safe = Number.isSafeInteger(cents) && cents >= 0 ? cents : 0;
  const whole = Math.trunc(safe / 100);
  const frac = String(safe % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Parses a decimal currency input string (e.g. "12.50" or "40") into exact integer cents
 * without floating-point multiplication drift.
 */
export function parseDecimalMoneyToCents(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, '');
  if (!trimmed || !DECIMAL_MONEY_RE.test(trimmed)) {
    return null;
  }
  const [wholePart = '0', fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(2, '0').slice(0, 2);
  const cents = Number.parseInt(wholePart, 10) * 100 + Number.parseInt(paddedFrac, 10);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_AMOUNT_CENTS) {
    return null;
  }
  return cents;
}

export function formatCostCategoryLabel(category: OpenFinanceCostCategory): string {
  switch (category) {
    case 'domain':
      return 'Domain Registration';
    case 'hosting':
      return 'Hosting & Edge Runtime';
    case 'storage':
      return 'Backup Storage';
    case 'ai_tooling':
      return 'AI & Research Tooling';
    case 'archival_subscriptions':
      return 'Archival Subscriptions';
    case 'other':
      return 'Other Operating Cost';
  }
}

export function formatCostCadenceLabel(cadence: OpenFinanceCostCadence): string {
  switch (cadence) {
    case 'monthly':
      return 'Monthly';
    case 'annual':
      return 'Annual';
    case 'one_time':
      return 'One-Time';
  }
}

export function normalizeUiOpenFinanceConfig(input: UiOpenFinanceConfigInput = {}): OpenFinanceConfig {
  const seenPlatforms = new Set<DonationPlatformId>();
  const platforms: OpenFinancePlatformConfig[] = [];

  for (const entry of input.platforms ?? []) {
    if (seenPlatforms.has(entry.platform)) {
      throw new RangeError(`Duplicate donation platform '${entry.platform}'.`);
    }
    seenPlatforms.add(entry.platform);
    const spec = DONATION_PLATFORM_REGISTRY[entry.platform];
    const validated = entry.url
      ? validateDonationPlatformUrl(entry.platform, entry.url)
      : entry.handle
        ? buildDonationPlatformUrl(entry.platform, entry.handle)
        : ({ ok: false, error: `${spec.name} requires a valid HTTPS URL or handle.` } as const);
    if (!validated.ok) {
      throw new RangeError(validated.error);
    }
    platforms.push({
      platform: entry.platform,
      url: validated.url,
      handle: validated.handle,
      label: entry.label?.trim() || spec.defaultCtaLabel,
      ...(entry.description?.trim() ? { description: entry.description.trim() } : {}),
      enabled: entry.enabled !== false,
    });
  }

  const seenIds = new Set<string>();
  const costItems: OpenFinanceCostItem[] = [];
  for (const item of input.cost_items ?? []) {
    const id = item.id.trim();
    if (!id || seenIds.has(id)) {
      throw new RangeError(`Invalid or duplicate cost item id '${item.id}'.`);
    }
    if (
      !Number.isInteger(item.amount_cents) ||
      item.amount_cents < 0 ||
      item.amount_cents > MAX_AMOUNT_CENTS
    ) {
      throw new RangeError(`Cost item '${id}' amount_cents must be a non-negative integer.`);
    }
    seenIds.add(id);
    let receiptUrl: string | undefined;
    if (item.receipt_url?.trim()) {
      const check = validateReceiptHttpsUrl(item.receipt_url);
      if (!check.ok) {
        throw new RangeError(`Cost item '${id}' receipt_url is invalid: ${check.error}`);
      }
      receiptUrl = check.url;
    }
    let incurredDate: string | undefined;
    if (item.incurred_date?.trim()) {
      const trimmedDate = item.incurred_date.trim();
      if (!isOpenFinanceIsoDate(trimmedDate)) {
        throw new RangeError(`Cost item '${id}' incurred_date must be YYYY-MM-DD.`);
      }
      incurredDate = trimmedDate;
    }
    costItems.push({
      id,
      label: item.label.trim() || id,
      category: item.category,
      cadence: item.cadence,
      amount_cents: item.amount_cents,
      ...(item.vendor?.trim() ? { vendor: item.vendor.trim() } : {}),
      ...(item.notes?.trim() ? { notes: item.notes.trim() } : {}),
      ...(receiptUrl ? { receipt_url: receiptUrl } : {}),
      ...(incurredDate ? { incurred_date: incurredDate } : {}),
      active: item.active !== false,
    });
  }

  const enabledPlatforms = platforms.filter((p) => p.enabled);
  let primaryPlatform = input.primary_platform ?? null;
  if (primaryPlatform !== null && !enabledPlatforms.some((p) => p.platform === primaryPlatform)) {
    throw new RangeError(`Primary platform '${primaryPlatform}' must be configured and enabled.`);
  }
  if (primaryPlatform === null) {
    primaryPlatform = enabledPlatforms[0]?.platform ?? null;
  }

  return {
    page_title: input.page_title?.trim() || 'Open Finance & Support',
    nav_label: input.nav_label?.trim() || 'Support',
    supporter_message:
      input.supporter_message !== undefined
        ? input.supporter_message.trim()
        : 'This family archive publishes its real operating costs so relatives and supporters can see what it takes to preserve records online.',
    currency: input.currency ?? 'USD',
    visibility: {
      show_support_page: input.visibility?.show_support_page ?? true,
      show_in_nav: input.visibility?.show_in_nav ?? true,
      show_in_footer: input.visibility?.show_in_footer ?? true,
    },
    primary_platform: primaryPlatform,
    platforms,
    cost_items: costItems,
    funding_goal: input.funding_goal ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expectNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Expected non-empty string for ${field}`);
  }
  return value.trim();
}

function expectNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Expected non-negative integer for ${field}`);
  }
  return value;
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Expected boolean for ${field}`);
  }
  return value;
}

export function parseUiOpenFinanceSummary(raw: unknown): OpenFinancePublicSummary {
  if (!isRecord(raw)) {
    throw new Error('Expected JSON object for open-finance summary');
  }
  if (!isOpenFinanceCurrency(raw['currency'])) {
    throw new Error('Invalid currency in open-finance summary');
  }
  if (!isRecord(raw['visibility'])) {
    throw new Error('Expected visibility object');
  }
  if (!isRecord(raw['totals'])) {
    throw new Error('Expected totals object');
  }
  if (!Array.isArray(raw['platforms'])) {
    throw new Error('Expected platforms array');
  }
  if (!Array.isArray(raw['cost_items'])) {
    throw new Error('Expected cost_items array');
  }

  const platforms: OpenFinancePublicPlatform[] = raw['platforms'].map((entry, idx) => {
    if (!isRecord(entry) || !isDonationPlatformId(entry['platform'])) {
      throw new Error(`Invalid platform at platforms[${idx}]`);
    }
    const rawUrl = expectNonEmptyString(entry['url'], `platforms[${idx}].url`);
    const urlCheck = validateDonationPlatformUrl(entry['platform'], rawUrl);
    if (!urlCheck.ok) {
      throw new Error(`Unsafe donation URL at platforms[${idx}]: ${urlCheck.error}`);
    }
    const spec = DONATION_PLATFORM_REGISTRY[entry['platform']];
    return {
      platform: entry['platform'],
      name: spec.name,
      url: urlCheck.url,
      host: urlCheck.host,
      handle: urlCheck.handle,
      label:
        typeof entry['label'] === 'string' && entry['label'].trim()
          ? entry['label'].trim()
          : spec.defaultCtaLabel,
      ...(typeof entry['description'] === 'string' && entry['description'].trim()
        ? { description: entry['description'].trim() }
        : {}),
      is_primary: expectBoolean(entry['is_primary'], `platforms[${idx}].is_primary`),
    };
  });

  const costItems: OpenFinancePublicCostItem[] = raw['cost_items'].map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new Error(`Expected object at cost_items[${idx}]`);
    }
    if (!isOpenFinanceCostCategory(entry['category'])) {
      throw new Error(`Invalid category at cost_items[${idx}]`);
    }
    if (!isOpenFinanceCostCadence(entry['cadence'])) {
      throw new Error(`Invalid cadence at cost_items[${idx}]`);
    }
    let receiptUrl: string | undefined;
    if (typeof entry['receipt_url'] === 'string' && entry['receipt_url'].trim()) {
      const check = validateReceiptHttpsUrl(entry['receipt_url']);
      if (!check.ok) {
        throw new Error(`Unsafe receipt_url at cost_items[${idx}]: ${check.error}`);
      }
      receiptUrl = check.url;
    }
    let incurredDate: string | undefined;
    if (typeof entry['incurred_date'] === 'string' && entry['incurred_date'].trim()) {
      const trimmedDate = entry['incurred_date'].trim();
      if (!isOpenFinanceIsoDate(trimmedDate)) {
        throw new Error(`Invalid incurred_date at cost_items[${idx}]`);
      }
      incurredDate = trimmedDate;
    }
    return {
      id: expectNonEmptyString(entry['id'], `cost_items[${idx}].id`),
      label: expectNonEmptyString(entry['label'], `cost_items[${idx}].label`),
      category: entry['category'],
      cadence: entry['cadence'],
      amount_cents: expectNonNegativeInt(entry['amount_cents'], `cost_items[${idx}].amount_cents`),
      monthly_equivalent_cents: expectNonNegativeInt(
        entry['monthly_equivalent_cents'],
        `cost_items[${idx}].monthly_equivalent_cents`
      ),
      annual_equivalent_cents: expectNonNegativeInt(
        entry['annual_equivalent_cents'],
        `cost_items[${idx}].annual_equivalent_cents`
      ),
      ...(typeof entry['vendor'] === 'string' && entry['vendor'].trim()
        ? { vendor: entry['vendor'].trim() }
        : {}),
      ...(typeof entry['notes'] === 'string' && entry['notes'].trim()
        ? { notes: entry['notes'].trim() }
        : {}),
      ...(receiptUrl ? { receipt_url: receiptUrl } : {}),
      ...(incurredDate ? { incurred_date: incurredDate } : {}),
    };
  });

  let fundingGoal: OpenFinanceFundingGoalSummary | null = null;
  if (raw['funding_goal'] !== null && raw['funding_goal'] !== undefined) {
    if (!isRecord(raw['funding_goal'])) {
      throw new Error('Invalid funding_goal object');
    }
    const period = raw['funding_goal']['period'];
    if (period !== 'monthly' && period !== 'annual') {
      throw new Error('Invalid funding_goal.period');
    }
    fundingGoal = {
      period,
      target_cents: expectNonNegativeInt(raw['funding_goal']['target_cents'], 'funding_goal.target_cents'),
      received_cents: expectNonNegativeInt(
        raw['funding_goal']['received_cents'],
        'funding_goal.received_cents'
      ),
      remaining_cents: expectNonNegativeInt(
        raw['funding_goal']['remaining_cents'],
        'funding_goal.remaining_cents'
      ),
      progress_percent: expectNonNegativeInt(
        raw['funding_goal']['progress_percent'],
        'funding_goal.progress_percent'
      ),
      raw_percent: expectNonNegativeInt(raw['funding_goal']['raw_percent'], 'funding_goal.raw_percent'),
      ...(typeof raw['funding_goal']['label'] === 'string' && raw['funding_goal']['label'].trim()
        ? { label: raw['funding_goal']['label'].trim() }
        : {}),
      ...(typeof raw['funding_goal']['as_of_date'] === 'string' && raw['funding_goal']['as_of_date'].trim()
        ? { as_of_date: raw['funding_goal']['as_of_date'].trim() }
        : {}),
    };
  }

  return {
    page_title: expectNonEmptyString(raw['page_title'], 'page_title'),
    nav_label: expectNonEmptyString(raw['nav_label'], 'nav_label'),
    supporter_message: typeof raw['supporter_message'] === 'string' ? raw['supporter_message'] : '',
    currency: raw['currency'],
    visibility: {
      show_support_page: expectBoolean(
        raw['visibility']['show_support_page'],
        'visibility.show_support_page'
      ),
      show_in_nav: expectBoolean(raw['visibility']['show_in_nav'], 'visibility.show_in_nav'),
      show_in_footer: expectBoolean(raw['visibility']['show_in_footer'], 'visibility.show_in_footer'),
    },
    platforms,
    cost_items: costItems,
    totals: {
      recurring_monthly_direct_cents: expectNonNegativeInt(
        raw['totals']['recurring_monthly_direct_cents'],
        'totals.recurring_monthly_direct_cents'
      ),
      recurring_annual_direct_cents: expectNonNegativeInt(
        raw['totals']['recurring_annual_direct_cents'],
        'totals.recurring_annual_direct_cents'
      ),
      monthly_operating_cents: expectNonNegativeInt(
        raw['totals']['monthly_operating_cents'],
        'totals.monthly_operating_cents'
      ),
      annual_operating_cents: expectNonNegativeInt(
        raw['totals']['annual_operating_cents'],
        'totals.annual_operating_cents'
      ),
      one_time_cents: expectNonNegativeInt(raw['totals']['one_time_cents'], 'totals.one_time_cents'),
      first_year_total_cents: expectNonNegativeInt(
        raw['totals']['first_year_total_cents'],
        'totals.first_year_total_cents'
      ),
      active_item_count: expectNonNegativeInt(raw['totals']['active_item_count'], 'totals.active_item_count'),
    },
    funding_goal: fundingGoal,
    updated_at: typeof raw['updated_at'] === 'string' && raw['updated_at'] ? raw['updated_at'] : null,
  };
}

export function parseUiOpenFinanceAdminConfig(raw: unknown): OpenFinanceAdminConfigResponse {
  if (!isRecord(raw) || !isRecord(raw['config'])) {
    throw new Error('Expected JSON object with config for admin open-finance payload');
  }
  const summary = parseUiOpenFinanceSummary(raw['summary']);
  const rawCfg = raw['config'];
  if (!isOpenFinanceCurrency(rawCfg['currency'])) {
    throw new Error('Invalid config.currency');
  }
  if (!isRecord(rawCfg['visibility'])) {
    throw new Error('Expected config.visibility');
  }
  if (!Array.isArray(rawCfg['platforms']) || !Array.isArray(rawCfg['cost_items'])) {
    throw new Error('Expected config.platforms and config.cost_items arrays');
  }

  const platforms: UiOpenFinancePlatformInput[] = rawCfg['platforms'].map((p, idx) => {
    if (!isRecord(p) || !isDonationPlatformId(p['platform'])) {
      throw new Error(`Invalid config.platforms[${idx}]`);
    }
    return {
      platform: p['platform'],
      url: expectNonEmptyString(p['url'], `config.platforms[${idx}].url`),
      label: typeof p['label'] === 'string' ? p['label'] : undefined,
      description: typeof p['description'] === 'string' ? p['description'] : undefined,
      enabled: typeof p['enabled'] === 'boolean' ? p['enabled'] : true,
    };
  });

  const costItems: OpenFinanceCostItem[] = rawCfg['cost_items'].map((item, idx) => {
    if (
      !isRecord(item) ||
      !isOpenFinanceCostCategory(item['category']) ||
      !isOpenFinanceCostCadence(item['cadence'])
    ) {
      throw new Error(`Invalid config.cost_items[${idx}]`);
    }
    let receiptUrl: string | undefined;
    if (typeof item['receipt_url'] === 'string' && item['receipt_url'].trim()) {
      const check = validateReceiptHttpsUrl(item['receipt_url']);
      if (!check.ok) {
        throw new Error(`Unsafe receipt_url at config.cost_items[${idx}]: ${check.error}`);
      }
      receiptUrl = check.url;
    }
    let incurredDate: string | undefined;
    if (typeof item['incurred_date'] === 'string' && item['incurred_date'].trim()) {
      const trimmedDate = item['incurred_date'].trim();
      if (!isOpenFinanceIsoDate(trimmedDate)) {
        throw new Error(`Invalid incurred_date at config.cost_items[${idx}]`);
      }
      incurredDate = trimmedDate;
    }
    return {
      id: expectNonEmptyString(item['id'], `config.cost_items[${idx}].id`),
      label: expectNonEmptyString(item['label'], `config.cost_items[${idx}].label`),
      category: item['category'],
      cadence: item['cadence'],
      amount_cents: expectNonNegativeInt(item['amount_cents'], `config.cost_items[${idx}].amount_cents`),
      ...(typeof item['vendor'] === 'string' && item['vendor'].trim()
        ? { vendor: item['vendor'].trim() }
        : {}),
      ...(typeof item['notes'] === 'string' && item['notes'].trim() ? { notes: item['notes'].trim() } : {}),
      ...(receiptUrl ? { receipt_url: receiptUrl } : {}),
      ...(incurredDate ? { incurred_date: incurredDate } : {}),
      active: typeof item['active'] === 'boolean' ? item['active'] : true,
    };
  });

  let fundingGoal: OpenFinanceFundingGoal | null = null;
  if (rawCfg['funding_goal'] !== null && rawCfg['funding_goal'] !== undefined) {
    if (!isRecord(rawCfg['funding_goal'])) {
      throw new Error('Invalid config.funding_goal');
    }
    const period = rawCfg['funding_goal']['period'];
    if (period !== 'monthly' && period !== 'annual') {
      throw new Error('Invalid config.funding_goal.period');
    }
    fundingGoal = {
      enabled: expectBoolean(rawCfg['funding_goal']['enabled'], 'config.funding_goal.enabled'),
      period,
      target_cents: expectNonNegativeInt(
        rawCfg['funding_goal']['target_cents'],
        'config.funding_goal.target_cents'
      ),
      received_cents: expectNonNegativeInt(
        rawCfg['funding_goal']['received_cents'],
        'config.funding_goal.received_cents'
      ),
      ...(typeof rawCfg['funding_goal']['label'] === 'string' && rawCfg['funding_goal']['label'].trim()
        ? { label: rawCfg['funding_goal']['label'].trim() }
        : {}),
      ...(typeof rawCfg['funding_goal']['as_of_date'] === 'string' &&
      rawCfg['funding_goal']['as_of_date'].trim()
        ? { as_of_date: rawCfg['funding_goal']['as_of_date'].trim() }
        : {}),
    };
  }

  const primaryPlatform =
    rawCfg['primary_platform'] === null || rawCfg['primary_platform'] === undefined
      ? null
      : isDonationPlatformId(rawCfg['primary_platform'])
        ? rawCfg['primary_platform']
        : (() => {
            throw new Error('Invalid config.primary_platform');
          })();

  const config = normalizeUiOpenFinanceConfig({
    page_title: expectNonEmptyString(rawCfg['page_title'], 'config.page_title'),
    nav_label: expectNonEmptyString(rawCfg['nav_label'], 'config.nav_label'),
    supporter_message: typeof rawCfg['supporter_message'] === 'string' ? rawCfg['supporter_message'] : '',
    currency: rawCfg['currency'],
    visibility: {
      show_support_page: expectBoolean(
        rawCfg['visibility']['show_support_page'],
        'config.visibility.show_support_page'
      ),
      show_in_nav: expectBoolean(rawCfg['visibility']['show_in_nav'], 'config.visibility.show_in_nav'),
      show_in_footer: expectBoolean(
        rawCfg['visibility']['show_in_footer'],
        'config.visibility.show_in_footer'
      ),
    },
    primary_platform: primaryPlatform,
    platforms,
    cost_items: costItems,
    funding_goal: fundingGoal,
  });

  return {
    config,
    summary,
    updated_at: typeof raw['updated_at'] === 'string' && raw['updated_at'] ? raw['updated_at'] : null,
    updated_by: typeof raw['updated_by'] === 'string' && raw['updated_by'] ? raw['updated_by'] : null,
    persistence_available:
      typeof raw['persistence_available'] === 'boolean' ? raw['persistence_available'] : true,
  };
}
