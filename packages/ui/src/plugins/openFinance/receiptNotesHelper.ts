import {
  formatCostCategoryLabel,
  UI_OPEN_FINANCE_COST_CATEGORIES,
  type UiOpenFinanceCostCategory,
  type UiOpenFinancePublicCostItem,
} from '../../lib/openFinanceModel.js';

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security check rejecting ASCII control characters in receipt URLs
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007F\\]/;
const ENCODED_SLASH_RE = /%(?:2f|5c)/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMBEDDED_RECEIPT_MD_RE = /\s*\[Receipt\]\((https:\/\/[^)\s]+)\)\s*$/;
const EMBEDDED_DATE_TAG_RE = /^\s*\[Date:\s*(\d{4}-\d{2}-\d{2})\]\s*/;

export type UiReceiptUrlCheckResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly error: string };

/**
 * Validates an optional HTTPS receipt or invoice link on a ledger cost item.
 * Rejects non-HTTPS protocols, credentials, custom ports, whitespace/control chars, and path traversal.
 */
export function validateSafeHttpsReceiptUrl(rawUrl: string): UiReceiptUrlCheckResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Receipt URL must not be empty when provided.' };
  }
  if (trimmed.length > 220) {
    return { ok: false, error: 'Receipt URL must be 220 characters or fewer.' };
  }
  if (CONTROL_OR_SPACE_RE.test(trimmed)) {
    return {
      ok: false,
      error: 'Receipt URL must not contain spaces, control characters, or backslashes.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Receipt URL must be a valid https:// URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Receipt URL must start with https://.' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Receipt URL must not contain embedded credentials.' };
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

export interface ParsedCostItemMetadata {
  readonly cleanNotes: string;
  readonly receiptUrl: string | null;
  readonly incurredDate: string | null;
}

/**
 * Extracts optional validated HTTPS receipt URL and YYYY-MM-DD invoice date from a cost item,
 * supporting both structured server fields and lossless `notes` metadata tags.
 */
export function parseCostItemMetadata(item: {
  readonly notes?: string | undefined;
  readonly receipt_url?: unknown;
  readonly incurred_date?: unknown;
}): ParsedCostItemMetadata {
  let working = (item.notes ?? '').trim();
  let embeddedReceipt: string | null = null;
  let embeddedDate: string | null = null;

  const receiptMatch = working.match(EMBEDDED_RECEIPT_MD_RE);
  if (receiptMatch?.[1]) {
    const checked = validateSafeHttpsReceiptUrl(receiptMatch[1]);
    if (checked.ok) {
      embeddedReceipt = checked.url;
      working = working.slice(0, receiptMatch.index).trim();
    }
  }

  const dateMatch = working.match(EMBEDDED_DATE_TAG_RE);
  if (dateMatch?.[1] && ISO_DATE_RE.test(dateMatch[1])) {
    embeddedDate = dateMatch[1];
    working = working.slice(dateMatch[0].length).trim();
  }

  let explicitReceipt: string | null = null;
  if (typeof item.receipt_url === 'string' && item.receipt_url.trim()) {
    const checked = validateSafeHttpsReceiptUrl(item.receipt_url);
    if (checked.ok) {
      explicitReceipt = checked.url;
    }
  }

  const explicitDate =
    typeof item.incurred_date === 'string' && ISO_DATE_RE.test(item.incurred_date.trim())
      ? item.incurred_date.trim()
      : null;

  return {
    cleanNotes: working,
    receiptUrl: explicitReceipt ?? embeddedReceipt,
    incurredDate: explicitDate ?? embeddedDate,
  };
}

/**
 * Composes human notes plus optional YYYY-MM-DD invoice date and validated HTTPS receipt URL
 * into a lossless `notes` string (<= 300 chars) so metadata round-trips cleanly across all stores.
 */
export function composeCostItemNotes(params: {
  readonly cleanNotes: string;
  readonly receiptUrl?: string;
  readonly incurredDate?: string;
}): string {
  const parts: string[] = [];
  const dateTrimmed = params.incurredDate?.trim() ?? '';
  if (dateTrimmed && ISO_DATE_RE.test(dateTrimmed)) {
    parts.push(`[Date: ${dateTrimmed}]`);
  }
  const clean = params.cleanNotes.trim();
  if (clean) {
    parts.push(clean);
  }
  const urlTrimmed = params.receiptUrl?.trim() ?? '';
  if (urlTrimmed) {
    parts.push(`[Receipt](${urlTrimmed})`);
  }
  return parts.join(' ').slice(0, 300).trim();
}

export interface CategoryMonthlyBarRow {
  readonly category: UiOpenFinanceCostCategory;
  readonly label: string;
  readonly itemCount: number;
  readonly monthlyCents: number;
  readonly annualCents: number;
  readonly sharePercent: number;
}

/**
 * Computes zero-baseline recurring monthly cost breakdown rows grouped by expense category.
 */
export function buildCategoryMonthlyBars(
  costItems: readonly UiOpenFinancePublicCostItem[],
  totalMonthlyOperatingCents: number
): readonly CategoryMonthlyBarRow[] {
  if (totalMonthlyOperatingCents <= 0) {
    return [];
  }

  const buckets = new Map<
    UiOpenFinanceCostCategory,
    { monthlyCents: number; annualCents: number; itemCount: number }
  >();

  for (const item of costItems) {
    if (item.cadence === 'one_time' || item.monthly_equivalent_cents <= 0) {
      continue;
    }
    const prev = buckets.get(item.category) ?? { monthlyCents: 0, annualCents: 0, itemCount: 0 };
    buckets.set(item.category, {
      monthlyCents: prev.monthlyCents + item.monthly_equivalent_cents,
      annualCents: prev.annualCents + item.annual_equivalent_cents,
      itemCount: prev.itemCount + 1,
    });
  }

  const rows: CategoryMonthlyBarRow[] = [];
  for (const category of UI_OPEN_FINANCE_COST_CATEGORIES) {
    const bucket = buckets.get(category);
    if (!bucket || bucket.monthlyCents <= 0) {
      continue;
    }
    const rawPct = (bucket.monthlyCents * 100) / totalMonthlyOperatingCents;
    const clampedPct = Math.min(100, Math.max(0, Math.round(rawPct * 10) / 10));
    rows.push({
      category,
      label: formatCostCategoryLabel(category),
      itemCount: bucket.itemCount,
      monthlyCents: bucket.monthlyCents,
      annualCents: bucket.annualCents,
      sharePercent: clampedPct,
    });
  }

  rows.sort((a, b) => b.monthlyCents - a.monthlyCents || a.label.localeCompare(b.label));
  return rows;
}

/**
 * Formats an ISO-8601 timestamp into a zero-padded tabular UTC date (`YYYY-MM-DD`).
 */
export function formatTabularUtcDate(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const trimmed = iso.trim();
  if (ISO_DATE_RE.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed;
  }
  const yyyy = String(parsed.getUTCFullYear()).padStart(4, '0');
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}
