import {
  buildUiDonationPlatformUrl,
  computeUiOpenFinanceTotals,
  formatCentsToDecimalInput,
  parseDecimalMoneyToCents,
  UI_DONATION_PLATFORM_REGISTRY,
  type UiDonationPlatformId,
  type UiOpenFinanceConfig,
  type UiOpenFinanceConfigInput,
  type UiOpenFinanceCostCadence,
  type UiOpenFinanceCostCategory,
  type UiOpenFinanceCostItem,
  type UiOpenFinanceCurrency,
} from '../../lib/openFinanceModel.js';
import {
  composeCostItemNotes,
  parseCostItemMetadata,
  validateSafeHttpsReceiptUrl,
} from './receiptNotesHelper.js';

export interface PlatformDraftRow {
  readonly platform: UiDonationPlatformId;
  readonly urlOrHandle: string;
  readonly label: string;
  readonly description: string;
  readonly enabled: boolean;
}

export interface CostItemDraftRow {
  readonly id: string;
  readonly label: string;
  readonly category: UiOpenFinanceCostCategory;
  readonly cadence: UiOpenFinanceCostCadence;
  readonly amountText: string;
  readonly vendor: string;
  readonly receiptUrl: string;
  readonly incurredDate: string;
  readonly notes: string;
  readonly active: boolean;
}

export interface OpenFinanceDraftState {
  readonly pageTitle: string;
  readonly navLabel: string;
  readonly supporterMessage: string;
  readonly currency: UiOpenFinanceCurrency;
  readonly showSupportPage: boolean;
  readonly showInNav: boolean;
  readonly showInFooter: boolean;
  readonly primaryPlatform: UiDonationPlatformId | '';
  readonly platforms: readonly PlatformDraftRow[];
  readonly costItems: readonly CostItemDraftRow[];
  readonly goalEnabled: boolean;
  readonly goalPeriod: 'monthly' | 'annual';
  readonly goalTargetText: string;
  readonly goalReceivedText: string;
  readonly goalLabel: string;
  readonly goalAsOfDate: string;
}

export type SaveFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export function configToDraft(config: UiOpenFinanceConfig): OpenFinanceDraftState {
  return {
    pageTitle: config.page_title,
    navLabel: config.nav_label,
    supporterMessage: config.supporter_message,
    currency: config.currency,
    showSupportPage: config.visibility.show_support_page,
    showInNav: config.visibility.show_in_nav,
    showInFooter: config.visibility.show_in_footer,
    primaryPlatform: config.primary_platform ?? '',
    platforms: config.platforms.map((p) => ({
      platform: p.platform,
      urlOrHandle: p.url,
      label: p.label,
      description: p.description ?? '',
      enabled: p.enabled,
    })),
    costItems: config.cost_items.map((item) => {
      const meta = parseCostItemMetadata(
        item as typeof item & { receipt_url?: unknown; incurred_date?: unknown }
      );
      return {
        id: item.id,
        label: item.label,
        category: item.category,
        cadence: item.cadence,
        amountText: formatCentsToDecimalInput(item.amount_cents),
        vendor: item.vendor ?? '',
        receiptUrl: meta.receiptUrl ?? '',
        incurredDate: meta.incurredDate ?? '',
        notes: meta.cleanNotes,
        active: item.active !== false,
      };
    }),
    goalEnabled: config.funding_goal?.enabled ?? false,
    goalPeriod: config.funding_goal?.period ?? 'annual',
    goalTargetText: config.funding_goal
      ? formatCentsToDecimalInput(config.funding_goal.target_cents)
      : '0.00',
    goalReceivedText: config.funding_goal
      ? formatCentsToDecimalInput(config.funding_goal.received_cents)
      : '0.00',
    goalLabel: config.funding_goal?.label ?? '',
    goalAsOfDate: config.funding_goal?.as_of_date ?? '',
  };
}

export function buildConfigInputFromDraft(
  draft: OpenFinanceDraftState
):
  | { readonly ok: true; readonly payload: UiOpenFinanceConfigInput }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> } {
  const errors: Record<string, string> = {};

  const pageTitle = draft.pageTitle.trim();
  if (!pageTitle) {
    errors['pageTitle'] = 'Support page title is required.';
  }
  const navLabel = draft.navLabel.trim();
  if (!navLabel) {
    errors['navLabel'] = 'Navigation label is required.';
  }

  const platformsPayload: {
    platform: UiDonationPlatformId;
    url: string;
    label: string;
    description?: string;
    enabled: boolean;
  }[] = [];

  for (const row of draft.platforms) {
    const spec = UI_DONATION_PLATFORM_REGISTRY[row.platform];
    const urlResult = buildUiDonationPlatformUrl(row.platform, row.urlOrHandle);
    if (!urlResult.ok) {
      errors[`platform.${row.platform}`] = urlResult.error;
      continue;
    }
    platformsPayload.push({
      platform: row.platform,
      url: urlResult.url,
      label: row.label.trim() || spec.defaultCtaLabel,
      ...(row.description.trim() ? { description: row.description.trim() } : {}),
      enabled: row.enabled,
    });
  }

  const costItemsPayload: UiOpenFinanceCostItem[] = [];
  for (const row of draft.costItems) {
    const label = row.label.trim();
    if (!label) {
      errors[`cost.${row.id}.label`] = 'Cost item label is required.';
    }
    const cents = parseDecimalMoneyToCents(row.amountText);
    if (cents === null) {
      errors[`cost.${row.id}.amount`] = 'Enter a valid non-negative amount (for example, 12.50).';
      continue;
    }

    let validatedReceiptUrl = '';
    if (row.receiptUrl.trim()) {
      const receiptCheck = validateSafeHttpsReceiptUrl(row.receiptUrl);
      if (!receiptCheck.ok) {
        errors[`cost.${row.id}.receiptUrl`] = receiptCheck.error;
        continue;
      }
      validatedReceiptUrl = receiptCheck.url;
    }

    const trimmedIncurredDate = row.incurredDate.trim();
    if (trimmedIncurredDate && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedIncurredDate)) {
      errors[`cost.${row.id}.incurredDate`] = 'Invoice date must use YYYY-MM-DD format.';
      continue;
    }

    const composedNotes = composeCostItemNotes({
      cleanNotes: row.notes,
      receiptUrl: validatedReceiptUrl,
      incurredDate: trimmedIncurredDate,
    });

    costItemsPayload.push({
      id: row.id,
      label: label || row.id,
      category: row.category,
      cadence: row.cadence,
      amount_cents: cents,
      ...(row.vendor.trim() ? { vendor: row.vendor.trim() } : {}),
      ...(composedNotes ? { notes: composedNotes } : {}),
      active: row.active,
    });
  }

  let fundingGoalPayload: UiOpenFinanceConfigInput['funding_goal'] = null;
  if (draft.goalEnabled) {
    const targetCents = parseDecimalMoneyToCents(draft.goalTargetText);
    const receivedCents = parseDecimalMoneyToCents(draft.goalReceivedText);
    if (targetCents === null) {
      errors['goalTarget'] = 'Target amount must be a valid non-negative amount.';
    }
    if (receivedCents === null) {
      errors['goalReceived'] = 'Received amount must be a valid non-negative amount.';
    }
    if (draft.goalAsOfDate.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(draft.goalAsOfDate.trim())) {
      errors['goalAsOfDate'] = 'As-of date must use YYYY-MM-DD format.';
    }
    if (targetCents !== null && receivedCents !== null) {
      fundingGoalPayload = {
        enabled: true,
        period: draft.goalPeriod,
        target_cents: targetCents,
        received_cents: receivedCents,
        ...(draft.goalLabel.trim() ? { label: draft.goalLabel.trim() } : {}),
        ...(draft.goalAsOfDate.trim() ? { as_of_date: draft.goalAsOfDate.trim() } : {}),
      };
    }
  }

  const enabledPlatformIds = new Set(platformsPayload.filter((p) => p.enabled).map((p) => p.platform));
  const resolvedPrimary =
    draft.primaryPlatform && enabledPlatformIds.has(draft.primaryPlatform)
      ? draft.primaryPlatform
      : (platformsPayload.find((p) => p.enabled)?.platform ?? null);

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    payload: {
      page_title: pageTitle,
      nav_label: navLabel,
      supporter_message: draft.supporterMessage.trim(),
      currency: draft.currency,
      visibility: {
        show_support_page: draft.showSupportPage,
        show_in_nav: draft.showInNav,
        show_in_footer: draft.showInFooter,
      },
      primary_platform: resolvedPrimary,
      platforms: platformsPayload,
      cost_items: costItemsPayload,
      funding_goal: fundingGoalPayload,
    },
  };
}

export function computeDraftPreviewTotals(costItems: readonly CostItemDraftRow[]) {
  const items: UiOpenFinanceCostItem[] = costItems.map((row) => ({
    id: row.id,
    label: row.label,
    category: row.category,
    cadence: row.cadence,
    amount_cents: parseDecimalMoneyToCents(row.amountText) ?? 0,
    active: row.active,
  }));
  return computeUiOpenFinanceTotals(items);
}

export function addPlatformToDraft(
  prev: OpenFinanceDraftState,
  platformId: UiDonationPlatformId
): OpenFinanceDraftState {
  const spec = UI_DONATION_PLATFORM_REGISTRY[platformId];
  return {
    ...prev,
    platforms: [
      ...prev.platforms,
      {
        platform: platformId,
        urlOrHandle: '',
        label: spec.defaultCtaLabel,
        description: '',
        enabled: true,
      },
    ],
    primaryPlatform: prev.primaryPlatform || platformId,
  };
}

export function movePlatformInDraft(
  prev: OpenFinanceDraftState,
  index: number,
  direction: -1 | 1
): OpenFinanceDraftState {
  const target = index + direction;
  if (target < 0 || target >= prev.platforms.length) {
    return prev;
  }
  const next = [...prev.platforms];
  const current = next[index];
  const swap = next[target];
  if (!current || !swap) {
    return prev;
  }
  next[index] = swap;
  next[target] = current;
  return { ...prev, platforms: next };
}

export function removePlatformFromDraft(
  prev: OpenFinanceDraftState,
  platform: UiDonationPlatformId
): OpenFinanceDraftState {
  const remaining = prev.platforms.filter((p) => p.platform !== platform);
  const nextPrimary =
    prev.primaryPlatform === platform
      ? (remaining.find((p) => p.enabled)?.platform ?? '')
      : prev.primaryPlatform;
  return { ...prev, platforms: remaining, primaryPlatform: nextPrimary };
}

export function updatePlatformInDraft(
  prev: OpenFinanceDraftState,
  platform: UiDonationPlatformId,
  patch: Partial<PlatformDraftRow>
): OpenFinanceDraftState {
  return {
    ...prev,
    platforms: prev.platforms.map((p) => (p.platform === platform ? { ...p, ...patch } : p)),
  };
}

export function addCostItemToDraft(prev: OpenFinanceDraftState): OpenFinanceDraftState {
  const existingIds = new Set(prev.costItems.map((i) => i.id));
  let n = prev.costItems.length + 1;
  let candidate = `cost-${n}`;
  while (existingIds.has(candidate)) {
    n += 1;
    candidate = `cost-${n}`;
  }
  return {
    ...prev,
    costItems: [
      ...prev.costItems,
      {
        id: candidate,
        label: '',
        category: 'hosting',
        cadence: 'monthly',
        amountText: '0.00',
        vendor: '',
        receiptUrl: '',
        incurredDate: '',
        notes: '',
        active: true,
      },
    ],
  };
}

export function updateCostItemInDraft(
  prev: OpenFinanceDraftState,
  id: string,
  patch: Partial<CostItemDraftRow>
): OpenFinanceDraftState {
  return {
    ...prev,
    costItems: prev.costItems.map((c) => (c.id === id ? { ...c, ...patch } : c)),
  };
}
