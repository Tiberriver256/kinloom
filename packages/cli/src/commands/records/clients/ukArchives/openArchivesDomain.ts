import { CliValidationError } from '../../../../errors.js';
import { collapseWhitespace, extractFormHiddenInputs, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import { RecordRuntimeError } from '../../runtime/types.js';

export const FREEBMD_BASE = 'https://www.freebmd.org.uk';
export const FREEBMD_SEARCH = `${FREEBMD_BASE}/cgi/search.pl`;
export const FREEBMD_CGI_BASE = `${FREEBMD_BASE}/cgi/`;
export const ALLOWED_FREEBMD_HOSTS = ['www.freebmd.org.uk'] as const;
export const FREEBMD_MIN_YEAR = 1837;
export const FREEBMD_MAX_YEAR = 2026;

export const NRO_BASE = 'https://nrocatalogue.norfolk.gov.uk';
export const NRO_BROWSE = `${NRO_BASE}/index.php/informationobject/browse`;
export const ALLOWED_NRO_HOSTS = ['nrocatalogue.norfolk.gov.uk'] as const;

export const LINCOLNSHIRE_BASE = 'https://www.lincolnshirearchives.org.uk';
export const LINCOLNSHIRE_HOME = `${LINCOLNSHIRE_BASE}/`;
export const LINCOLNSHIRE_SCAN_ORDER_URL = `${LINCOLNSHIRE_BASE}/FAQs.aspx#licensing`;
export const LINCOLNSHIRE_OFFLINE_SCAN_NOTE =
  'Catalogue metadata only; digitised scans are not served directly in CalmView. Order copies via Lincolnshire Archives Image Orders & Licensing.';
export const ALLOWED_LINCOLNSHIRE_HOSTS = ['www.lincolnshirearchives.org.uk'] as const;

export const DEFAULT_LINCOLNSHIRE_SEARCH_INPUT =
  'ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl01$SearchText';
export const DEFAULT_LINCOLNSHIRE_SEARCH_SUBMIT =
  'ctl00$main$search_DSCoverySearch1$ctl00_main_search_DSCoverySearch1_ctl02$discoveryadvanccedsearch';

export type FreebmdEventType = 'births' | 'marriages' | 'deaths' | 'all';
export type FreebmdConcreteEventType = Exclude<FreebmdEventType, 'all'>;
export type FreebmdQuarter = 'Mar' | 'Jun' | 'Sep' | 'Dec';

export const FREEBMD_FORM_TYPES: Readonly<Record<FreebmdEventType, string>> = {
  births: 'Births',
  marriages: 'Marriages',
  deaths: 'Deaths',
  all: 'All',
};

const FREEBMD_TYPE_ALIASES: Readonly<Record<string, FreebmdEventType>> = {
  births: 'births',
  birth: 'births',
  marriages: 'marriages',
  marriage: 'marriages',
  deaths: 'deaths',
  death: 'deaths',
  all: 'all',
};

const FREEBMD_CONCRETE_TYPES: Readonly<Record<string, FreebmdConcreteEventType>> = {
  births: 'births',
  marriages: 'marriages',
  deaths: 'deaths',
};

const FREEBMD_QUARTER_MAP: Readonly<Record<string, FreebmdQuarter>> = {
  mar: 'Mar',
  jun: 'Jun',
  sep: 'Sep',
  dec: 'Dec',
};

const FREEBMD_SEARCHDATA_TYPE_MAP: Readonly<Record<string, FreebmdConcreteEventType>> = {
  '0': 'births',
  '1': 'deaths',
  '2': 'marriages',
};

const FREEBMD_SEARCHDATA_QUARTER_MAP: Readonly<Record<string, FreebmdQuarter>> = {
  '1': 'Mar',
  '2': 'Jun',
  '3': 'Sep',
  '4': 'Dec',
};

const QUARTER_HEADING_RE = /^(births|marriages|deaths)\s+(mar|jun|sep|dec)\s*(\d{4})$/i;
const YEAR_4_RE = /^\d{4}$/;

export interface FreebmdSectionHeading {
  readonly eventType: FreebmdConcreteEventType;
  readonly quarter: FreebmdQuarter;
  readonly year: number;
}

export interface FreebmdDistrictOption {
  readonly id: string;
  readonly label: string;
}

export interface FreebmdFormMeta {
  readonly db: string;
  readonly v: string;
  readonly districts: readonly FreebmdDistrictOption[];
}

export interface FreebmdRecord {
  readonly event_type: FreebmdConcreteEventType;
  readonly quarter: FreebmdQuarter;
  readonly year: number;
  readonly surname: string;
  readonly given: string;
  readonly extra: string;
  readonly district: string;
  readonly volume: string;
  readonly page: string;
  readonly info_url: string;
}

export interface FreebmdCachePayload {
  readonly records: FreebmdRecord[];
}

export interface NroCatalogueRecord {
  readonly reference_code: string;
  readonly title: string;
  readonly level_description: string;
  readonly dates: string;
  readonly scope_and_content: string;
  readonly creation_details: string;
  readonly slug: string;
  readonly record_url: string;
}

export interface NroSearchPayload {
  readonly total: number;
  readonly records: NroCatalogueRecord[];
}

export interface LincolnshireFormMeta {
  readonly hiddenFields: Readonly<Record<string, string>>;
  readonly searchInputName: string;
  readonly submitButtonName: string;
  readonly submitButtonValue: string;
}

export interface LincolnshireCatalogueRecord {
  readonly reference: string;
  readonly alt_reference: string;
  readonly title: string;
  readonly date: string;
  readonly record_url: string;
  readonly scan_availability: 'offline_order_required';
  readonly scan_order_url: string;
}

export interface LincolnshireSearchPayload {
  readonly total: number;
  readonly offline_scan_note: string;
  readonly scan_order_url: string;
  readonly records: LincolnshireCatalogueRecord[];
}

export function isFreebmdCachePayload(value: unknown): value is FreebmdCachePayload {
  return isPlainRecord(value) && Array.isArray(value['records']);
}

export function isNroSearchPayload(value: unknown): value is NroSearchPayload {
  return isPlainRecord(value) && typeof value['total'] === 'number' && Array.isArray(value['records']);
}

export function isLincolnshireSearchPayload(value: unknown): value is LincolnshireSearchPayload {
  return (
    isPlainRecord(value) &&
    typeof value['total'] === 'number' &&
    typeof value['offline_scan_note'] === 'string' &&
    typeof value['scan_order_url'] === 'string' &&
    Array.isArray(value['records'])
  );
}

function strAt(list: readonly string[], idx: number): string {
  return list[idx] ?? '';
}

function safeResolveUrl(href: string, base: string): string {
  const trimmed = href.trim();
  if (!trimmed) {
    return '';
  }
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return '';
  }
}

function safeDecodePercent(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function normalizeFreebmdType(raw: string | undefined): FreebmdEventType {
  if (!raw?.trim()) {
    return 'births';
  }
  const normalized = FREEBMD_TYPE_ALIASES[raw.trim().toLowerCase()];
  if (!normalized) {
    throw new CliValidationError(
      `Invalid value '${raw}' for '--type'. Expected one of: births, marriages, deaths, all.`
    );
  }
  return normalized;
}

export function parseFreebmdYear(raw: string | undefined, flagName: string): number | null {
  if (raw === undefined || raw.trim() === '') {
    return null;
  }
  const cleaned = raw.trim();
  if (!YEAR_4_RE.test(cleaned)) {
    throw new CliValidationError(`Invalid value '${raw}' for '${flagName}'; expected a 4-digit year (YYYY).`);
  }
  const year = Number.parseInt(cleaned, 10);
  if (year < FREEBMD_MIN_YEAR) {
    throw new CliValidationError(
      `${flagName} must be ${FREEBMD_MIN_YEAR} or later (England & Wales civil registration began in September 1837).`
    );
  }
  if (year > FREEBMD_MAX_YEAR) {
    throw new CliValidationError(`${flagName} must be ${FREEBMD_MAX_YEAR} or earlier.`);
  }
  return year;
}

export function extractFreebmdFormMeta(html: string): FreebmdFormMeta {
  const $ = loadHtml(html);
  const db = ($('input[name="db"]').attr('value') ?? '').trim();
  const v = ($('input[name="v"]').attr('value') ?? '').trim();
  if (!db || !v) {
    throw new RecordRuntimeError(
      'FreeBMD search form tokens (db/v) not found (page layout may have changed).'
    );
  }
  const districts: FreebmdDistrictOption[] = [];
  $('select[name="districtid"] option').each((_idx, el) => {
    const id = ($(el).attr('value') ?? '').trim();
    const label = collapseWhitespace($(el).text());
    if (id && id.toLowerCase() !== 'all' && label) {
      districts.push({ id, label });
    }
  });
  return { db, v, districts };
}

export function resolveFreebmdDistrictIds(
  district: string,
  options: readonly FreebmdDistrictOption[]
): string[] {
  const cleaned = collapseWhitespace(district);
  if (!cleaned) {
    return [];
  }
  if (/^\d+$/.test(cleaned)) {
    return [cleaned];
  }
  const needle = cleaned.toLowerCase();
  const exact: string[] = [];
  const partial: string[] = [];
  for (const opt of options) {
    const baseName = opt.label
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim()
      .toLowerCase();
    if (baseName === needle) {
      exact.push(opt.id);
    } else if (opt.label.toLowerCase().includes(needle)) {
      partial.push(opt.id);
    }
  }
  return (exact.length > 0 ? exact : partial).slice(0, 10);
}

export function parseFreebmdQuarterHeading(raw: string): FreebmdSectionHeading | null {
  const match = QUARTER_HEADING_RE.exec(collapseWhitespace(raw));
  if (!match) {
    return null;
  }
  const eventType = FREEBMD_CONCRETE_TYPES[strAt(match, 1).toLowerCase()];
  const quarter = FREEBMD_QUARTER_MAP[strAt(match, 2).toLowerCase()];
  const year = Number.parseInt(strAt(match, 3), 10);
  if (!eventType || !quarter) {
    return null;
  }
  return { eventType, quarter, year };
}

interface FreebmdColumnMap {
  readonly surname: number;
  readonly given: number;
  readonly extra: number | null;
  readonly district: number;
  readonly volume: number;
  readonly page: number;
}

function detectFreebmdColumns(headers: readonly string[]): FreebmdColumnMap | null {
  const lower = headers.map((h) => h.toLowerCase());
  const surname = lower.findIndex((h) => h.includes('surname'));
  const given = lower.findIndex((h) => h.includes('first name') || h.includes('given'));
  const district = lower.findIndex((h) => h.includes('district'));
  const volume = lower.findIndex((h) => h === 'vol' || h.includes('volume'));
  const page = lower.findIndex((h) => h.includes('page'));
  if (surname < 0 || district < 0 || volume < 0 || page < 0) {
    return null;
  }
  const extraIdx = lower.findIndex(
    (h, idx) =>
      idx !== surname &&
      idx !== given &&
      idx !== district &&
      idx !== volume &&
      idx !== page &&
      (h.includes('age') || h.includes('mother') || h.includes('spouse'))
  );
  return {
    surname,
    given: given >= 0 ? given : surname + 1,
    extra: extraIdx >= 0 ? extraIdx : null,
    district,
    volume,
    page,
  };
}

function parseFreebmdSearchDataFallback(html: string): FreebmdRecord[] {
  const startMatch = /var\s+searchData\s*=\s*new\s+Array\s*\(([\s\S]*?)\)\s*(?:;|\/\/-->|<\/script>)/i.exec(
    html
  );
  if (!startMatch?.[1]) {
    return [];
  }
  const block = startMatch[1];
  const entries: string[] = [];
  const strRe = /"((?:\\.|[^"\\])*)"/g;
  let match: RegExpExecArray | null = strRe.exec(block);
  while (match !== null) {
    entries.push(strAt(match, 1).replace(/\\"/g, '"'));
    match = strRe.exec(block);
  }

  let currentSection: FreebmdSectionHeading | null = null;
  let prevSurname = '';
  let prevGiven = '';
  let prevExtra = '';
  let prevDistrict = '';
  let prevVolume = '';
  const out: FreebmdRecord[] = [];

  const carry = (rawCell: string, prev: string): string => {
    if (rawCell === '') {
      return prev;
    }
    if (rawCell === ' ') {
      return '';
    }
    return collapseWhitespace(safeDecodePercent(rawCell));
  };

  for (const entry of entries) {
    const parts = entry.split(';');
    if (parts[0] === ' ' && parts.length >= 4) {
      const eventType = FREEBMD_SEARCHDATA_TYPE_MAP[strAt(parts, 1)];
      const quarter = FREEBMD_SEARCHDATA_QUARTER_MAP[strAt(parts, 2)];
      const year = Number.parseInt(strAt(parts, 3), 10);
      if (eventType && quarter && Number.isInteger(year)) {
        currentSection = { eventType, quarter, year };
      }
      continue;
    }
    if (!currentSection || parts.length < 8) {
      continue;
    }
    prevSurname = carry(strAt(parts, 1), prevSurname);
    prevGiven = carry(strAt(parts, 2), prevGiven);
    prevExtra = carry(strAt(parts, 3), prevExtra);
    prevDistrict = carry(strAt(parts, 5), prevDistrict);
    prevVolume = carry(strAt(parts, 6), prevVolume);
    const page = collapseWhitespace(safeDecodePercent(strAt(parts, 7)));
    const refToken = strAt(parts, 8).trim();
    const infoUrl = refToken ? `${FREEBMD_CGI_BASE}information.pl?r=${encodeURIComponent(refToken)}` : '';
    if (!prevSurname && !prevGiven && !prevDistrict) {
      continue;
    }
    out.push({
      event_type: currentSection.eventType,
      quarter: currentSection.quarter,
      year: currentSection.year,
      surname: prevSurname,
      given: prevGiven,
      extra: prevExtra,
      district: prevDistrict,
      volume: prevVolume,
      page,
      info_url: infoUrl,
    });
  }
  return out;
}

export function parseFreebmdResults(html: string): FreebmdRecord[] {
  const $ = loadHtml(html);
  let targetTable: ReturnType<typeof $> | null = null;
  let colMap: FreebmdColumnMap | null = null;

  $('table').each((_tIdx, tblEl) => {
    if (targetTable !== null) {
      return;
    }
    const headerCells = $(tblEl)
      .find('tr')
      .first()
      .children('th')
      .map((_cIdx, thEl) => collapseWhitespace($(thEl).text()))
      .get();
    const detected = detectFreebmdColumns(headerCells);
    if (detected !== null) {
      targetTable = $(tblEl);
      colMap = detected;
    }
  });

  if (targetTable === null || colMap === null) {
    return parseFreebmdSearchDataFallback(html);
  }

  const columns: FreebmdColumnMap = colMap;
  const rows = (targetTable as ReturnType<typeof $>).find('tr');
  let currentSection: FreebmdSectionHeading | null = null;
  const records: FreebmdRecord[] = [];

  rows.slice(1).each((_rIdx, trEl) => {
    const cells = $(trEl)
      .children('th, td')
      .map((_cIdx, cellEl) => collapseWhitespace($(cellEl).text()))
      .get();
    if (cells.length <= 2) {
      const heading = parseFreebmdQuarterHeading(cells.join(' '));
      if (heading !== null) {
        currentSection = heading;
      }
      return;
    }
    if (currentSection === null) {
      return;
    }

    const surname = strAt(cells, columns.surname);
    const given = strAt(cells, columns.given);
    const extra = columns.extra !== null ? strAt(cells, columns.extra) : '';
    const district = strAt(cells, columns.district);
    const volume = strAt(cells, columns.volume);
    const page = strAt(cells, columns.page);
    if (!surname && !given && !district && !volume && !page) {
      return;
    }

    const infoHref = $(trEl).find('a[href*="information.pl"]').first().attr('href') ?? '';

    records.push({
      event_type: currentSection.eventType,
      quarter: currentSection.quarter,
      year: currentSection.year,
      surname,
      given,
      extra,
      district,
      volume,
      page,
      info_url: safeResolveUrl(infoHref, FREEBMD_CGI_BASE),
    });
  });

  if (records.length === 0) {
    return parseFreebmdSearchDataFallback(html);
  }
  return records;
}

export function parseNroBrowseResults(html: string): NroSearchPayload {
  const $ = loadHtml(html);
  const headingText = collapseWhitespace($('h1').first().text());
  const totalMatch = /showing\s+([\d,]+)\s+results?/i.exec(headingText);
  const parsedTotal = totalMatch?.[1] ? Number.parseInt(totalMatch[1].replaceAll(',', ''), 10) : 0;

  const articles = $('article').length > 0 ? $('article') : $('.search-result');
  const records: NroCatalogueRecord[] = [];

  articles.each((_idx, artEl) => {
    const node = $(artEl);
    const titleAnchor = node.find('p.title a[href], h3 a[href]').first();
    const fallbackAnchor = titleAnchor.length > 0 ? titleAnchor : node.find('a[href]').first();
    const title = collapseWhitespace(
      fallbackAnchor.length > 0 ? fallbackAnchor.text() : node.find('p.title, h3').first().text()
    );
    const href = (fallbackAnchor.attr('href') ?? '').trim();
    const reference_code = collapseWhitespace(node.find('.reference-code').first().text());
    const level_description = collapseWhitespace(node.find('.level-description').first().text());
    const dates = collapseWhitespace(node.find('.dates').first().text());
    const scope_and_content = collapseWhitespace(node.find('.scope-and-content').first().text());
    const creation_details = collapseWhitespace(node.find('.creation-details').first().text());

    if (!title && !reference_code) {
      return;
    }

    const clipboardSlug = (
      node.find('[data-clipboard-slug]').first().attr('data-clipboard-slug') ?? ''
    ).trim();
    const record_url = safeResolveUrl(href, NRO_BASE);
    const slug =
      clipboardSlug ||
      (record_url
        ? (new URL(record_url).pathname
            .split('/')
            .filter((s) => s.length > 0)
            .at(-1) ?? '')
        : '');

    records.push({
      reference_code,
      title,
      level_description,
      dates,
      scope_and_content,
      creation_details,
      slug,
      record_url,
    });
  });

  const total = parsedTotal > 0 ? parsedTotal : records.length;
  return { total, records };
}

export function extractLincolnshireFormMeta(html: string): LincolnshireFormMeta {
  const $ = loadHtml(html);
  const hiddenFields = extractFormHiddenInputs($, 'form#aspnetForm');
  if (!hiddenFields['__VIEWSTATE']) {
    throw new RecordRuntimeError(
      'Lincolnshire Archives CalmView search form tokens (__VIEWSTATE) not found (page layout may have changed).'
    );
  }
  const searchInput = $('input[name*="SearchText"]').first();
  const submitButton = $('input[type="submit"][name*="search" i]').first();
  const searchInputName = (searchInput.attr('name') ?? '').trim() || DEFAULT_LINCOLNSHIRE_SEARCH_INPUT;
  const submitButtonName = (submitButton.attr('name') ?? '').trim() || DEFAULT_LINCOLNSHIRE_SEARCH_SUBMIT;
  const submitButtonValue = (submitButton.attr('value') ?? '').trim() || 'Search';
  return {
    hiddenFields,
    searchInputName,
    submitButtonName,
    submitButtonValue,
  };
}

export function parseLincolnshireResults(html: string): LincolnshireSearchPayload {
  const $ = loadHtml(html);
  const pageText = collapseWhitespace($('body').text());
  const countMatch = /\b\d+\s+to\s+\d+\s+of\s+([\d,]+)\b/i.exec(pageText);
  const parsedTotal = countMatch?.[1] ? Number.parseInt(countMatch[1].replaceAll(',', ''), 10) : 0;

  const table = $('table#overviewlist, table.overview').first();
  const records: LincolnshireCatalogueRecord[] = [];

  if (table.length > 0) {
    const rowNodes =
      table.find('tr.record').length > 0
        ? table.find('tr.record')
        : table.find('tbody tr').filter((_i, trEl) => !$(trEl).hasClass('overviewheading'));

    rowNodes.each((_idx, trEl) => {
      const tds = $(trEl).children('td');
      if (tds.length < 3) {
        return;
      }
      const cells = tds.map((_cIdx, tdEl) => collapseWhitespace($(tdEl).text())).get();
      const reference = strAt(cells, 0);
      const alt_reference = strAt(cells, 1);
      const title = strAt(cells, 2);
      const date = strAt(cells, 3);
      if (!reference && !title) {
        return;
      }
      const href = ($(trEl).find('a[href]').first().attr('href') ?? '').trim();
      records.push({
        reference,
        alt_reference,
        title,
        date,
        record_url: safeResolveUrl(href, LINCOLNSHIRE_BASE),
        scan_availability: 'offline_order_required',
        scan_order_url: LINCOLNSHIRE_SCAN_ORDER_URL,
      });
    });
  }

  const total = parsedTotal > 0 ? parsedTotal : records.length;
  return {
    total,
    offline_scan_note: LINCOLNSHIRE_OFFLINE_SCAN_NOTE,
    scan_order_url: LINCOLNSHIRE_SCAN_ORDER_URL,
    records,
  };
}
