import { type FieldErrorMap, getFirstFieldError, type MutableFieldErrorMap } from './formValidation.js';

export const BOOK_PUBLISHING_SERVER_PLUGIN_ID = 'kinloom-book-publishing';

export const UI_BOOK_TRIM_PRESETS = [
  { id: 'us-letter-landscape', label: 'US Letter Landscape (11 × 8.5 in)' },
  { id: 'a4-landscape', label: 'A4 Landscape (11.69 × 8.27 in)' },
  { id: 'photo-10x8-landscape', label: 'Photo Landscape (10 × 8 in)' },
  { id: 'small-9x7-landscape', label: 'Small Landscape (9 × 7 in)' },
  { id: 'quarto-8.5x11', label: 'Heirloom Quarto (8.5 × 11 in)' },
  { id: 'trade-6x9', label: 'US Trade (6 × 9 in)' },
] as const;

export type UiBookTrimPresetId = (typeof UI_BOOK_TRIM_PRESETS)[number]['id'];

export const UI_BOOK_BINDINGS = [
  { id: 'hardcover-casewrap-glossy', label: 'Casewrap Glossy Hardcover' },
  { id: 'hardcover-casewrap-matte', label: 'Casewrap Matte Hardcover' },
] as const;

export type UiBookBindingStyle = (typeof UI_BOOK_BINDINGS)[number]['id'];

export const UI_BOOK_PAPER_STOCKS = [
  { id: '80lb-coated-white-color', label: '80# Coated White Color (444 PPI)' },
  { id: '60lb-uncoated-white-color', label: '60# Uncoated White Color (380 PPI)' },
] as const;

export type UiBookPaperStock = (typeof UI_BOOK_PAPER_STOCKS)[number]['id'];

export const UI_BOOK_SHIPPING_LEVELS = [
  { id: 'mail', label: 'Mail' },
  { id: 'ground', label: 'Ground' },
  { id: 'expedited', label: 'Expedited' },
  { id: 'express', label: 'Express' },
] as const;

export type UiBookShippingLevel = (typeof UI_BOOK_SHIPPING_LEVELS)[number]['id'];
export type UiBookEdition = 'public' | 'private';

export const UI_BOOK_DOWNLOAD_FORMATS = [
  {
    id: 'portrait-pdf',
    label: 'Portrait Print PDF (8.5 × 11 in)',
    shortLabel: 'Portrait PDF',
    description: 'Classic upright print layout for home printing and hardcover binding.',
  },
  {
    id: 'landscape-pdf',
    label: 'Landscape Monograph PDF (11 × 8.5 in)',
    shortLabel: 'Landscape PDF',
    description: 'Wide archival folio layout for large charts, maps, and spreads.',
  },
  {
    id: 'epub',
    label: 'Kindle / E-Reader (EPUB 3.0)',
    shortLabel: 'Kindle EPUB',
    description: 'Reflowable e-book for Kindle, Apple Books, Kobo, and tablets.',
  },
] as const;

export type UiBookDownloadFormat = (typeof UI_BOOK_DOWNLOAD_FORMATS)[number]['id'];

export interface UiBookShippingAddress {
  readonly name: string;
  readonly street1: string;
  readonly street2?: string;
  readonly city: string;
  readonly stateCode?: string;
  readonly countryCode: string;
  readonly postalCode: string;
  readonly phoneNumber: string;
}

export interface UiBookPrintJob {
  readonly providerId: string;
  readonly jobId: string;
  readonly externalId: string;
  readonly title: string;
  readonly status: string;
  readonly statusDetail?: string;
  readonly trackingUrls: readonly string[];
  readonly sandbox: boolean;
  readonly quantity: number;
  readonly updatedAt: string;
}

export interface UiBookStatusResponse {
  readonly plugin_id: string;
  readonly active_publisher: string;
  readonly publisher_provider: string;
  readonly environment: 'sandbox' | 'production';
  readonly pdf_renderer: string;
  readonly lulu_credentials_configured: boolean;
  readonly defaults: {
    readonly trim_preset: UiBookTrimPresetId;
    readonly binding: UiBookBindingStyle;
    readonly paper_stock: UiBookPaperStock;
    readonly shipping_level: UiBookShippingLevel;
    readonly contact_email: string;
  };
  readonly branches: readonly { readonly id: string; readonly label: string }[];
  readonly readiness: {
    readonly included_people: number;
    readonly excluded_living_people: number;
    readonly included_media: number;
    readonly excluded_living_media: number;
    readonly estimated_pages: number;
    readonly spine_width_in: number;
    readonly allow_spine_text: boolean;
    readonly provider_sku: string;
    readonly review_flags_detected: number;
  } | null;
  readonly current_content_hash?: string;
  readonly content_changed?: boolean;
  readonly cached_render?: UiBookCachedRender | null;
  readonly jobs: readonly UiBookPrintJob[];
}

export interface UiBookRenderSpec {
  readonly title: string;
  readonly subtitle: string;
  readonly dedication: string;
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
  readonly edition: UiBookEdition;
  readonly includeLiving: boolean;
  readonly allowLivingPortraits: boolean;
  readonly branchId: string;
  readonly rootPersonId: string;
  readonly proofMarks: boolean;
}

export interface UiBookCachedRender {
  readonly content_hash: string;
  readonly compiled_at: string;
  readonly renderer: string;
  readonly format?: UiBookDownloadFormat;
  readonly volume_number?: number | null;
  readonly total_volumes?: number;
  readonly volume_title?: string | null;
  readonly up_to_date: boolean;
  readonly spec: UiBookRenderSpec;
  readonly report: UiBookCompileResponse['report'];
  readonly artifacts: UiBookCompileResponse['artifacts'];
}

export interface UiBookCompileInput {
  readonly title?: string;
  readonly subtitle?: string;
  readonly dedication?: string;
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
  readonly edition: UiBookEdition;
  readonly includeLiving?: boolean;
  readonly acknowledgeReviewFlags?: boolean;
  readonly branchId?: string;
}

export interface UiBookCompileResponse {
  readonly cached?: boolean;
  readonly format?: UiBookDownloadFormat;
  readonly volume_number?: number | null;
  readonly total_volumes?: number;
  readonly volume_title?: string | null;
  readonly content_hash?: string;
  readonly compiled_at?: string;
  readonly spec?: UiBookRenderSpec;
  readonly renderer: string;
  readonly report: {
    readonly title: string;
    readonly subtitle: string;
    readonly edition: UiBookEdition;
    readonly colophonNotice: string;
    readonly counts: {
      readonly includedPeople: number;
      readonly excludedLivingPeople: number;
      readonly includedMedia: number;
      readonly excludedLivingMedia: number;
      readonly rawContentPages: number;
      readonly paddingPages: number;
      readonly finalPageCount: number;
    };
    readonly coverDimensions: {
      readonly totalWidthIn: number;
      readonly totalHeightIn: number;
      readonly spineWidthIn: number;
      readonly allowSpineText: boolean;
      readonly providerSku: string;
    };
    readonly warnings: readonly { readonly code: string; readonly message: string }[];
  };
  readonly artifacts: {
    readonly interior_pdf_url: string;
    readonly cover_pdf_url: string;
    readonly interior_bytes: number;
    readonly cover_bytes: number;
    readonly epub_url?: string;
    readonly epub_bytes?: number;
    readonly expires_at: string;
  };
}

export interface UiBookEstimateInput {
  readonly trimPreset: UiBookTrimPresetId;
  readonly binding: UiBookBindingStyle;
  readonly paperStock: UiBookPaperStock;
  readonly interiorPageCount: number;
  readonly quantity: number;
  readonly shippingLevel: UiBookShippingLevel;
  readonly shippingAddress: UiBookShippingAddress;
}

export interface UiBookEstimateResponse {
  readonly quote: {
    readonly providerId: string;
    readonly providerSku: string;
    readonly currency: string;
    readonly manufacturingCostCents: number;
    readonly shippingCostCents: number;
    readonly fulfillmentFeeCents: number;
    readonly taxCents: number;
    readonly totalCostCents: number;
    readonly sandbox: boolean;
  };
  readonly cover_dimensions: {
    readonly totalWidthIn: number;
    readonly totalHeightIn: number;
    readonly spineWidthIn: number;
    readonly allowSpineText: boolean;
    readonly providerSku: string;
  };
}

export interface UiBookSubmitJobInput extends UiBookCompileInput {
  readonly quantity: number;
  readonly shippingLevel: UiBookShippingLevel;
  readonly shippingAddress: UiBookShippingAddress;
  readonly contactEmail?: string;
  readonly confirmProduction?: boolean;
}

export interface UiBookSubmitJobResponse {
  readonly job: UiBookPrintJob;
}

export function formatBookCurrencyCents(cents: number, currency = 'USD'): string {
  const safe = Number.isFinite(cents) ? cents : 0;
  const amount = (safe / 100).toFixed(2);
  if (currency === 'USD') {
    return `$${amount}`;
  }
  return `${amount} ${currency}`;
}

export function formatBookByteSize(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.max(0, Math.round(bytes))} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatBookTimestampLabel(iso?: string | null): string {
  if (!iso?.trim()) {
    return '';
  }
  const trimmed = iso.trim();
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(trimmed);
  if (match?.[1] && match[2]) {
    return `${match[1]} ${match[2]} UTC`;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : '';
}

export function doesBookSpecMatchForm(
  spec: UiBookRenderSpec,
  form: {
    readonly title: string;
    readonly subtitle: string;
    readonly dedication: string;
    readonly trimPreset: UiBookTrimPresetId;
    readonly binding: UiBookBindingStyle;
    readonly paperStock: UiBookPaperStock;
    readonly edition: UiBookEdition;
    readonly includeLiving: boolean;
    readonly branchId: string;
  }
): boolean {
  const effectiveIncludeLiving = form.edition === 'private' ? form.includeLiving : false;
  return (
    spec.title === form.title.trim() &&
    spec.subtitle === form.subtitle.trim() &&
    spec.dedication === form.dedication.trim() &&
    spec.trimPreset === form.trimPreset &&
    spec.binding === form.binding &&
    spec.paperStock === form.paperStock &&
    spec.edition === form.edition &&
    spec.includeLiving === effectiveIncludeLiving &&
    spec.branchId === form.branchId.trim()
  );
}

export function formatBookJobStatusLabel(status: string): string {
  switch (status) {
    case 'created':
      return 'Created';
    case 'validating':
      return 'Validating PDFs';
    case 'ready_for_production':
      return 'Ready for Print';
    case 'in_production':
      return 'In Production';
    case 'shipped':
      return 'Shipped';
    case 'rejected':
      return 'Rejected';
    case 'canceled':
      return 'Canceled';
    default:
      return status;
  }
}

export type UiBookShippingFieldKey =
  | 'recipientName'
  | 'street1'
  | 'city'
  | 'postalCode'
  | 'countryCode'
  | 'phoneNumber';

export function validateUiShippingAddressFields(
  address: UiBookShippingAddress
): FieldErrorMap<UiBookShippingFieldKey> {
  const errors: MutableFieldErrorMap<UiBookShippingFieldKey> = {};
  if (!address.name.trim()) {
    errors.recipientName = 'Recipient name is required.';
  }
  if (!address.street1.trim()) {
    errors.street1 = 'Street address is required.';
  }
  if (!address.city.trim()) {
    errors.city = 'City is required.';
  }
  if (!/^[A-Za-z]{2}$/.test(address.countryCode.trim())) {
    errors.countryCode = 'Country must be a 2-letter ISO code (for example, US).';
  }
  if (!address.postalCode.trim()) {
    errors.postalCode = 'Postal code is required.';
  }
  if (address.phoneNumber.trim().length < 5) {
    errors.phoneNumber = 'Phone number is required for carrier delivery.';
  }
  return errors;
}

export function validateUiShippingAddress(address: UiBookShippingAddress): string | null {
  return getFirstFieldError(validateUiShippingAddressFields(address));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function parseDownloadFormat(value: unknown): UiBookDownloadFormat | undefined {
  for (const item of UI_BOOK_DOWNLOAD_FORMATS) {
    if (item.id === value) {
      return item.id;
    }
  }
  return undefined;
}

function parseTrimPreset(value: unknown): UiBookTrimPresetId {
  for (const preset of UI_BOOK_TRIM_PRESETS) {
    if (preset.id === value) {
      return preset.id;
    }
  }
  return 'us-letter-landscape';
}

function parseBinding(value: unknown): UiBookBindingStyle {
  for (const item of UI_BOOK_BINDINGS) {
    if (item.id === value) {
      return item.id;
    }
  }
  return 'hardcover-casewrap-glossy';
}

function parsePaperStock(value: unknown): UiBookPaperStock {
  for (const item of UI_BOOK_PAPER_STOCKS) {
    if (item.id === value) {
      return item.id;
    }
  }
  return '80lb-coated-white-color';
}

function parseShippingLevel(value: unknown): UiBookShippingLevel {
  for (const item of UI_BOOK_SHIPPING_LEVELS) {
    if (item.id === value) {
      return item.id;
    }
  }
  return 'ground';
}

function parsePrintJob(raw: unknown): UiBookPrintJob {
  if (!isRecord(raw) || typeof raw['jobId'] !== 'string') {
    throw new Error('Malformed print job record.');
  }
  const trackingRaw = Array.isArray(raw['trackingUrls']) ? raw['trackingUrls'] : [];
  return {
    providerId: asString(raw['providerId'], 'mock'),
    jobId: raw['jobId'],
    externalId: asString(raw['externalId']),
    title: asString(raw['title'], 'Archival Hardcover Book'),
    status: asString(raw['status'], 'created'),
    ...(typeof raw['statusDetail'] === 'string' ? { statusDetail: raw['statusDetail'] } : {}),
    trackingUrls: trackingRaw.filter((u): u is string => typeof u === 'string'),
    sandbox: asBoolean(raw['sandbox'], true),
    quantity: asNumber(raw['quantity'], 1),
    updatedAt: asString(raw['updatedAt']),
  };
}

function parseRenderSpec(raw: unknown): UiBookRenderSpec {
  const rec = isRecord(raw) ? raw : {};
  return {
    title: asString(rec['title']),
    subtitle: asString(rec['subtitle']),
    dedication: asString(rec['dedication']),
    trimPreset: parseTrimPreset(rec['trimPreset']),
    binding: parseBinding(rec['binding']),
    paperStock: parsePaperStock(rec['paperStock']),
    edition: rec['edition'] === 'private' ? 'private' : 'public',
    includeLiving: asBoolean(rec['includeLiving'], false),
    allowLivingPortraits: asBoolean(rec['allowLivingPortraits'], false),
    branchId: asString(rec['branchId']),
    rootPersonId: asString(rec['rootPersonId']),
    proofMarks: asBoolean(rec['proofMarks'], false),
  };
}

function parseBookReport(report: Record<string, unknown>): UiBookCompileResponse['report'] {
  const counts = isRecord(report['counts']) ? report['counts'] : {};
  const cover = isRecord(report['coverDimensions']) ? report['coverDimensions'] : {};
  const warningsRaw = Array.isArray(report['warnings']) ? report['warnings'] : [];
  return {
    title: asString(report['title']),
    subtitle: asString(report['subtitle']),
    edition: report['edition'] === 'private' ? 'private' : 'public',
    colophonNotice: asString(report['colophonNotice']),
    counts: {
      includedPeople: asNumber(counts['includedPeople']),
      excludedLivingPeople: asNumber(counts['excludedLivingPeople']),
      includedMedia: asNumber(counts['includedMedia']),
      excludedLivingMedia: asNumber(counts['excludedLivingMedia']),
      rawContentPages: asNumber(counts['rawContentPages']),
      paddingPages: asNumber(counts['paddingPages']),
      finalPageCount: asNumber(counts['finalPageCount'], 24),
    },
    coverDimensions: {
      totalWidthIn: asNumber(cover['totalWidthIn']),
      totalHeightIn: asNumber(cover['totalHeightIn']),
      spineWidthIn: asNumber(cover['spineWidthIn']),
      allowSpineText: asBoolean(cover['allowSpineText']),
      providerSku: asString(cover['providerSku']),
    },
    warnings: warningsRaw
      .filter((w): w is Record<string, unknown> => isRecord(w))
      .map((w) => ({ code: asString(w['code']), message: asString(w['message']) })),
  };
}

function parseBookArtifacts(artifacts: Record<string, unknown>): UiBookCompileResponse['artifacts'] {
  const epubUrl = asString(artifacts['epub_url']);
  const epubBytes = asNumber(artifacts['epub_bytes']);
  return {
    interior_pdf_url: asString(artifacts['interior_pdf_url']),
    cover_pdf_url: asString(artifacts['cover_pdf_url']),
    interior_bytes: asNumber(artifacts['interior_bytes']),
    cover_bytes: asNumber(artifacts['cover_bytes']),
    ...(epubUrl ? { epub_url: epubUrl, epub_bytes: epubBytes } : {}),
    expires_at: asString(artifacts['expires_at']),
  };
}

function parseCachedRender(raw: unknown): UiBookCachedRender | null {
  if (!isRecord(raw) || !isRecord(raw['report']) || !isRecord(raw['artifacts'])) {
    return null;
  }
  const contentHash = asString(raw['content_hash']);
  if (!contentHash) {
    return null;
  }
  const fmt = parseDownloadFormat(raw['format']);
  return {
    content_hash: contentHash,
    compiled_at: asString(raw['compiled_at']),
    renderer: asString(raw['renderer'], 'deterministic-pdf'),
    ...(fmt ? { format: fmt } : {}),
    ...(typeof raw['volume_number'] === 'number' || raw['volume_number'] === null
      ? { volume_number: raw['volume_number'] as number | null }
      : {}),
    ...(typeof raw['total_volumes'] === 'number' ? { total_volumes: raw['total_volumes'] } : {}),
    ...(typeof raw['volume_title'] === 'string' || raw['volume_title'] === null
      ? { volume_title: raw['volume_title'] as string | null }
      : {}),
    up_to_date: asBoolean(raw['up_to_date'], false),
    spec: parseRenderSpec(raw['spec']),
    report: parseBookReport(raw['report']),
    artifacts: parseBookArtifacts(raw['artifacts']),
  };
}

export function parseUiBookStatusResponse(raw: unknown): UiBookStatusResponse {
  if (!isRecord(raw) || typeof raw['plugin_id'] !== 'string' || typeof raw['active_publisher'] !== 'string') {
    throw new Error('Malformed book publishing status response.');
  }
  const defaultsRaw = isRecord(raw['defaults']) ? raw['defaults'] : {};
  const branchesRaw = Array.isArray(raw['branches']) ? raw['branches'] : [];
  const jobsRaw = Array.isArray(raw['jobs']) ? raw['jobs'] : [];
  const readinessRaw = isRecord(raw['readiness']) ? raw['readiness'] : null;
  const cachedRender = parseCachedRender(raw['cached_render']);

  return {
    plugin_id: raw['plugin_id'],
    active_publisher: raw['active_publisher'],
    publisher_provider: asString(raw['publisher_provider'], 'mock'),
    environment: raw['environment'] === 'production' ? 'production' : 'sandbox',
    pdf_renderer: asString(raw['pdf_renderer'], 'deterministic-pdf'),
    lulu_credentials_configured: asBoolean(raw['lulu_credentials_configured'], false),
    defaults: {
      trim_preset: parseTrimPreset(defaultsRaw['trim_preset']),
      binding: parseBinding(defaultsRaw['binding']),
      paper_stock: parsePaperStock(defaultsRaw['paper_stock']),
      shipping_level: parseShippingLevel(defaultsRaw['shipping_level']),
      contact_email: asString(defaultsRaw['contact_email']),
    },
    branches: branchesRaw
      .filter((b): b is Record<string, unknown> => isRecord(b) && typeof b['id'] === 'string')
      .map((b) => ({ id: asString(b['id']), label: asString(b['label'], asString(b['id'])) })),
    readiness: readinessRaw
      ? {
          included_people: asNumber(readinessRaw['included_people']),
          excluded_living_people: asNumber(readinessRaw['excluded_living_people']),
          included_media: asNumber(readinessRaw['included_media']),
          excluded_living_media: asNumber(readinessRaw['excluded_living_media']),
          estimated_pages: asNumber(readinessRaw['estimated_pages'], 24),
          spine_width_in: asNumber(readinessRaw['spine_width_in'], 0.25),
          allow_spine_text: asBoolean(readinessRaw['allow_spine_text']),
          provider_sku: asString(readinessRaw['provider_sku']),
          review_flags_detected: asNumber(readinessRaw['review_flags_detected']),
        }
      : null,
    ...(typeof raw['current_content_hash'] === 'string'
      ? { current_content_hash: raw['current_content_hash'] }
      : {}),
    ...(typeof raw['content_changed'] === 'boolean' ? { content_changed: raw['content_changed'] } : {}),
    cached_render: cachedRender,
    jobs: jobsRaw.map((j) => parsePrintJob(j)),
  };
}

export function parseUiBookCompileResponse(raw: unknown): UiBookCompileResponse {
  if (!isRecord(raw) || !isRecord(raw['report']) || !isRecord(raw['artifacts'])) {
    throw new Error('Malformed book compile response.');
  }
  const fmt = parseDownloadFormat(raw['format']);
  return {
    ...(typeof raw['cached'] === 'boolean' ? { cached: raw['cached'] } : {}),
    ...(fmt ? { format: fmt } : {}),
    ...(typeof raw['volume_number'] === 'number' || raw['volume_number'] === null
      ? { volume_number: raw['volume_number'] as number | null }
      : {}),
    ...(typeof raw['total_volumes'] === 'number' ? { total_volumes: raw['total_volumes'] } : {}),
    ...(typeof raw['volume_title'] === 'string' || raw['volume_title'] === null
      ? { volume_title: raw['volume_title'] as string | null }
      : {}),
    ...(typeof raw['content_hash'] === 'string' ? { content_hash: raw['content_hash'] } : {}),
    ...(typeof raw['compiled_at'] === 'string' ? { compiled_at: raw['compiled_at'] } : {}),
    ...(isRecord(raw['spec']) ? { spec: parseRenderSpec(raw['spec']) } : {}),
    renderer: asString(raw['renderer'], 'deterministic-pdf'),
    report: parseBookReport(raw['report']),
    artifacts: parseBookArtifacts(raw['artifacts']),
  };
}

export function parseUiBookEstimateResponse(raw: unknown): UiBookEstimateResponse {
  if (!isRecord(raw) || !isRecord(raw['quote']) || !isRecord(raw['cover_dimensions'])) {
    throw new Error('Malformed book cost estimate response.');
  }
  const quote = raw['quote'];
  const cover = raw['cover_dimensions'];
  return {
    quote: {
      providerId: asString(quote['providerId']),
      providerSku: asString(quote['providerSku']),
      currency: asString(quote['currency'], 'USD'),
      manufacturingCostCents: asNumber(quote['manufacturingCostCents']),
      shippingCostCents: asNumber(quote['shippingCostCents']),
      fulfillmentFeeCents: asNumber(quote['fulfillmentFeeCents']),
      taxCents: asNumber(quote['taxCents']),
      totalCostCents: asNumber(quote['totalCostCents']),
      sandbox: asBoolean(quote['sandbox'], true),
    },
    cover_dimensions: {
      totalWidthIn: asNumber(cover['totalWidthIn']),
      totalHeightIn: asNumber(cover['totalHeightIn']),
      spineWidthIn: asNumber(cover['spineWidthIn']),
      allowSpineText: asBoolean(cover['allowSpineText']),
      providerSku: asString(cover['providerSku']),
    },
  };
}

export function parseUiBookSubmitJobResponse(raw: unknown): UiBookSubmitJobResponse {
  if (!isRecord(raw) || !isRecord(raw['job'])) {
    throw new Error('Malformed book print job response.');
  }
  return { job: parsePrintJob(raw['job']) };
}

export interface UiBookMemberReadiness {
  readonly included_people: number;
  readonly excluded_living_people: number;
  readonly included_media: number;
  readonly excluded_living_media: number;
  readonly estimated_pages: number;
}

export interface UiBookVolumeSegment {
  readonly chapter_id: string;
  readonly chapter_title: string;
  readonly part_index: number | null;
  readonly part_count: number;
  readonly label: string;
  readonly people_count: number;
  readonly year_span: string;
  readonly first_person_name: string;
  readonly last_person_name: string;
}

export interface UiBookVolumePlanEntry {
  readonly volume_number: number;
  readonly total_volumes: number;
  readonly roman_numeral: string;
  readonly volume_key: string;
  readonly title: string;
  readonly subtitle: string;
  readonly people_count: number;
  readonly cited_sources_count: number;
  readonly media_count: number;
  readonly estimated_pages: number;
  readonly segments: readonly UiBookVolumeSegment[];
}

export interface UiBookVolumePlan {
  readonly is_multi_volume: boolean;
  readonly total_volumes: number;
  readonly total_people_count: number;
  readonly total_estimated_pages: number;
  readonly max_volume_pages: number;
  readonly volumes: readonly UiBookVolumePlanEntry[];
}

export interface UiBookMemberStatusResponse {
  readonly plugin_id: string;
  readonly pdf_available: boolean;
  readonly epub_available?: boolean;
  readonly branches: readonly { readonly id: string; readonly label: string }[];
  readonly readiness: UiBookMemberReadiness | null;
  readonly content_changed?: boolean;
  readonly cached_render?: UiBookCachedRender | null;
  readonly cached_renders_by_format?: Partial<Record<UiBookDownloadFormat, UiBookCachedRender>>;
  readonly volume_plan?: UiBookVolumePlan | null;
  readonly volume_plans_by_branch?: Readonly<Record<string, UiBookVolumePlan>>;
  readonly volume_plans_by_format?: Partial<
    Record<UiBookDownloadFormat, Readonly<Record<string, UiBookVolumePlan>>>
  >;
  readonly cached_renders_by_volume?: Readonly<Record<string, UiBookCachedRender>>;
}

export type UiBookCompileProgressStage =
  | 'checking_cache'
  | 'preparing_media'
  | 'typesetting'
  | 'rendering_interior'
  | 'rendering_cover'
  | 'saving';

export interface UiBookCompileProgress {
  readonly stage: UiBookCompileProgressStage;
  readonly percent: number;
  readonly message: string;
  readonly completed?: number;
  readonly total?: number;
}

export interface UiBookMemberCompileInput {
  readonly title?: string;
  readonly branchId?: string;
  readonly format?: UiBookDownloadFormat;
  readonly trimPreset?: UiBookTrimPresetId;
  readonly volumeNumber?: number;
}

function parseVolumePlan(raw: unknown): UiBookVolumePlan | null {
  if (!isRecord(raw) || !Array.isArray(raw['volumes'])) {
    return null;
  }
  const volumes: UiBookVolumePlanEntry[] = raw['volumes']
    .filter((v): v is Record<string, unknown> => isRecord(v))
    .map((v) => ({
      volume_number: asNumber(v['volume_number'], 1),
      total_volumes: asNumber(v['total_volumes'], 1),
      roman_numeral: asString(v['roman_numeral'], 'I'),
      volume_key: asString(v['volume_key'], 'vol-1'),
      title: asString(v['title'], 'Volume I'),
      subtitle: asString(v['subtitle']),
      people_count: asNumber(v['people_count']),
      cited_sources_count: asNumber(v['cited_sources_count']),
      media_count: asNumber(v['media_count']),
      estimated_pages: asNumber(v['estimated_pages'], 24),
      segments: Array.isArray(v['segments'])
        ? v['segments']
            .filter((seg): seg is Record<string, unknown> => isRecord(seg))
            .map((seg) => ({
              chapter_id: asString(seg['chapter_id']),
              chapter_title: asString(seg['chapter_title']),
              part_index: typeof seg['part_index'] === 'number' ? seg['part_index'] : null,
              part_count: asNumber(seg['part_count'], 1),
              label: asString(seg['label']),
              people_count: asNumber(seg['people_count']),
              year_span: asString(seg['year_span']),
              first_person_name: asString(seg['first_person_name']),
              last_person_name: asString(seg['last_person_name']),
            }))
        : [],
    }));
  return {
    is_multi_volume: asBoolean(raw['is_multi_volume'], volumes.length > 1),
    total_volumes: asNumber(raw['total_volumes'], volumes.length || 1),
    total_people_count: asNumber(raw['total_people_count']),
    total_estimated_pages: asNumber(raw['total_estimated_pages']),
    max_volume_pages: asNumber(raw['max_volume_pages'], 240),
    volumes,
  };
}

export function parseUiBookMemberStatusResponse(raw: unknown): UiBookMemberStatusResponse {
  if (!isRecord(raw) || typeof raw['plugin_id'] !== 'string') {
    throw new Error('Malformed member book status response.');
  }
  const branchesRaw = Array.isArray(raw['branches']) ? raw['branches'] : [];
  const readinessRaw = isRecord(raw['readiness']) ? raw['readiness'] : null;
  const cachedRender = parseCachedRender(raw['cached_render']);
  const cachedByFormatRaw = isRecord(raw['cached_renders_by_format'])
    ? raw['cached_renders_by_format']
    : null;
  const cachedByFormat: Partial<Record<UiBookDownloadFormat, UiBookCachedRender>> = {};
  if (cachedByFormatRaw) {
    for (const item of UI_BOOK_DOWNLOAD_FORMATS) {
      const parsedFmt = parseCachedRender(cachedByFormatRaw[item.id]);
      if (parsedFmt) {
        cachedByFormat[item.id] = parsedFmt;
      }
    }
  }
  return {
    plugin_id: raw['plugin_id'],
    pdf_available: asBoolean(raw['pdf_available'], false),
    ...(typeof raw['epub_available'] === 'boolean' ? { epub_available: raw['epub_available'] } : {}),
    branches: branchesRaw
      .filter((b): b is Record<string, unknown> => isRecord(b) && typeof b['id'] === 'string')
      .map((b) => ({ id: asString(b['id']), label: asString(b['label'], asString(b['id'])) })),
    readiness: readinessRaw
      ? {
          included_people: asNumber(readinessRaw['included_people']),
          excluded_living_people: asNumber(readinessRaw['excluded_living_people']),
          included_media: asNumber(readinessRaw['included_media']),
          excluded_living_media: asNumber(readinessRaw['excluded_living_media']),
          estimated_pages: asNumber(readinessRaw['estimated_pages'], 24),
        }
      : null,
    ...(typeof raw['content_changed'] === 'boolean' ? { content_changed: raw['content_changed'] } : {}),
    cached_render: cachedRender,
    ...(Object.keys(cachedByFormat).length > 0 ? { cached_renders_by_format: cachedByFormat } : {}),
    ...(() => {
      const volumePlan = parseVolumePlan(raw['volume_plan']);
      const plansRaw = isRecord(raw['volume_plans_by_branch']) ? raw['volume_plans_by_branch'] : null;
      const volumePlansByBranch: Record<string, UiBookVolumePlan> = {};
      if (plansRaw) {
        for (const [k, v] of Object.entries(plansRaw)) {
          const parsedPlan = parseVolumePlan(v);
          if (parsedPlan) {
            volumePlansByBranch[k] = parsedPlan;
          }
        }
      }
      const byFmtRaw = isRecord(raw['volume_plans_by_format']) ? raw['volume_plans_by_format'] : null;
      const volumePlansByFormat: Partial<Record<UiBookDownloadFormat, Record<string, UiBookVolumePlan>>> = {};
      if (byFmtRaw) {
        for (const fmtItem of UI_BOOK_DOWNLOAD_FORMATS) {
          const fmtMapRaw = byFmtRaw[fmtItem.id];
          if (isRecord(fmtMapRaw)) {
            const parsedMap: Record<string, UiBookVolumePlan> = {};
            for (const [bk, bv] of Object.entries(fmtMapRaw)) {
              const pPlan = parseVolumePlan(bv);
              if (pPlan) {
                parsedMap[bk] = pPlan;
              }
            }
            if (Object.keys(parsedMap).length > 0) {
              volumePlansByFormat[fmtItem.id] = parsedMap;
            }
          }
        }
      }
      const volCacheRaw = isRecord(raw['cached_renders_by_volume']) ? raw['cached_renders_by_volume'] : null;
      const cachedRendersByVolume: Record<string, UiBookCachedRender> = {};
      if (volCacheRaw) {
        for (const [k, v] of Object.entries(volCacheRaw)) {
          const parsedVol = parseCachedRender(v);
          if (parsedVol) {
            cachedRendersByVolume[k] = parsedVol;
          }
        }
      }
      return {
        ...(volumePlan ? { volume_plan: volumePlan } : {}),
        ...(Object.keys(volumePlansByBranch).length > 0
          ? { volume_plans_by_branch: volumePlansByBranch }
          : {}),
        ...(Object.keys(volumePlansByFormat).length > 0
          ? { volume_plans_by_format: volumePlansByFormat }
          : {}),
        ...(Object.keys(cachedRendersByVolume).length > 0
          ? { cached_renders_by_volume: cachedRendersByVolume }
          : {}),
      };
    })(),
  };
}
