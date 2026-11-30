import type { UrlSecurityPolicy } from '../../runtime/http.js';

export const YEARBOOKS_CACHE_SCHEMA = 2;
export const DEFAULT_CACHE_TTL_HOURS = 168;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_IA_FULLTEXT_COLLECTION = 'yearbooks';
export const YEARBOOKS_USER_AGENT = 'kinloom-yearbooks/1.0 (+https://github.com/Tiberriver256/kinloom)';

export const ANCESTOR_HUNT_BASE = 'https://theancestorhunt.com';
export const ANCESTOR_HUNT_DIRECTORY_URL = `${ANCESTOR_HUNT_BASE}/yearbooks.html`;
export const IA_BASE = 'https://archive.org';
export const IA_ADVANCED_SEARCH = `${IA_BASE}/advancedsearch.php`;
export const IA_FULLTEXT_SEARCH = `${IA_BASE}/services/search/beta/page_production/`;
export const IA_YEARBOOKS_COLLECTION_URL = `${IA_BASE}/details/yearbooks`;
export const CALIFORNIA_REVEALED_IA_URL = `${IA_BASE}/details/californiarevealed`;
export const TEXAS_PORTAL_BASE = 'https://texashistory.unt.edu';
export const TEXAS_PORTAL_OPENSEARCH = `${TEXAS_PORTAL_BASE}/search/opensearch/`;
export const FAMILYSEARCH_BOOKS_URL = 'https://www.familysearch.org/library/books/';
export const CYNDIS_LIST_YEARBOOKS_URL = 'https://www.cyndislist.com/schools/yearbooks/';
export const DIGITALNC_YEARBOOKS_URL = 'https://www.digitalnc.org/collections/yearbooks/';
export const CALIFORNIA_REVEALED_URL = 'https://californiarevealed.org/';
export const CALISPHERE_URL = 'https://calisphere.org/';
export const BERKELEY_YEARBOOKS_DATASET_URL =
  'https://people.eecs.berkeley.edu/~shiry/projects/yearbooks/yearbooks.html';
export const CLASSMATES_YEARBOOKS_URL = 'https://www.classmates.com/yearbooks/';

export const ANCESTOR_HUNT_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['theancestorhunt.com', 'www.theancestorhunt.com'],
  blockPrivateIps: true,
};

export const IA_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['.archive.org'],
  blockPrivateIps: true,
};

export const TEXAS_URL_POLICY: UrlSecurityPolicy = {
  allowedSchemes: ['https:'],
  allowedHosts: ['texashistory.unt.edu'],
  blockPrivateIps: true,
};

export type JurisdictionCountry = 'US' | 'CA';

export interface YearbookJurisdiction {
  readonly code: string;
  readonly name: string;
  readonly slug: string;
  readonly country: JurisdictionCountry;
  readonly aliases?: readonly string[];
}

export type ArchiveHostCategory =
  | 'Internet Archive'
  | 'California Revealed'
  | 'DigitalNC'
  | 'Portal to Texas History'
  | 'FamilySearch'
  | 'HathiTrust'
  | 'Local / Library';

export interface DirectoryEntry {
  readonly label: string;
  readonly url: string;
  readonly archive: ArchiveHostCategory;
  readonly city?: string | undefined;
  readonly section?: string | undefined;
  readonly context?: string | undefined;
}

export interface DirectoryStateIndexEntry {
  readonly label: string;
  readonly url: string;
  readonly state_code?: string | undefined;
}

export interface CachedDirectoryStatePayload {
  readonly source_url: string;
  readonly state_code: string;
  readonly state_name: string;
  readonly entries: readonly DirectoryEntry[];
}

export interface CachedDirectoryIndexPayload {
  readonly source_url: string;
  readonly states: readonly DirectoryStateIndexEntry[];
}

export type YearbookSearchSourceOption = 'ia' | 'texas' | 'all';
export type YearbookSearchHitSource = 'internet-archive' | 'portal-to-texas-history';

export interface YearbookAttendanceWindow {
  readonly from: number;
  readonly to: number;
}

export interface YearbookSearchHit {
  readonly source: YearbookSearchHitSource;
  readonly id: string;
  readonly title: string;
  readonly creator: string;
  readonly year: string;
  readonly date: string;
  readonly location?: string | undefined;
  readonly city?: string | undefined;
  readonly state?: string | undefined;
  readonly url: string;
  readonly followup_hint?: string | undefined;
}

export interface IaSearchPagePayload {
  readonly total: number;
  readonly query: string;
  readonly page: number;
  readonly rows: number;
  readonly hits: readonly YearbookSearchHit[];
}

export interface TexasYearbookPagePayload {
  readonly total: number;
  readonly query: string;
  readonly page: number;
  readonly hits: readonly YearbookSearchHit[];
}

export interface YearbookFulltextHit {
  readonly identifier: string;
  readonly title: string;
  readonly creator?: string | undefined;
  readonly year: string;
  readonly location?: string | undefined;
  readonly city?: string | undefined;
  readonly state?: string | undefined;
  readonly snippet: string;
  readonly url: string;
  readonly lookup_hint: string;
  readonly page_hint: string;
}

export interface IaFulltextPayload {
  readonly total: number;
  readonly query: string;
  readonly collection: string;
  readonly metadata_filter: string;
  readonly page: number;
  readonly rows: number;
  readonly hits: readonly YearbookFulltextHit[];
}

export type YearbookRole = 'student' | 'college' | 'faculty';
export type CheckFindingCode = 'AGE_OUT_OF_RANGE' | 'STATE_MISMATCH' | 'COUNTY_MISMATCH' | 'CITY_MISMATCH';
export type CheckFindingSeverity = 'warn' | 'conflict';
export type CheckVerdict = 'PASS' | 'WARN' | 'CONFLICT';

export interface YearbookCheckInput {
  readonly birthYear: number;
  readonly year: number;
  readonly expectedState?: string | undefined;
  readonly expectedCity?: string | undefined;
  readonly expectedCounty?: string | undefined;
  readonly candidateState?: string | undefined;
  readonly candidateCity?: string | undefined;
  readonly candidateCounty?: string | undefined;
  readonly school?: string | undefined;
  readonly role: YearbookRole;
}

export interface YearbookCheckFinding {
  readonly code: CheckFindingCode;
  readonly severity: CheckFindingSeverity;
  readonly message: string;
}

export interface YearbookCheckResult {
  readonly verdict: CheckVerdict;
  readonly role: YearbookRole;
  readonly birth_year: number;
  readonly yearbook_year: number;
  readonly age_in_year: number;
  readonly expected_graduation_year: number;
  readonly expected_high_school_window: YearbookAttendanceWindow;
  readonly implied_class_standing: string;
  readonly school?: string | undefined;
  readonly findings: readonly YearbookCheckFinding[];
}

export interface YearbookUrlResource {
  readonly name: string;
  readonly url: string;
  readonly access: 'open-access' | 'open-source-dataset' | 'commercial-closed';
  readonly note: string;
  readonly highlighted?: boolean | undefined;
}

export interface YearbookUrlsResult {
  readonly filters: {
    readonly school?: string | undefined;
    readonly city?: string | undefined;
    readonly state?: string | undefined;
    readonly state_name?: string | undefined;
    readonly name?: string | undefined;
    readonly year_from?: number | undefined;
    readonly year_to?: number | undefined;
  };
  readonly national_open_access: readonly YearbookUrlResource[];
  readonly state_regional_open_access: readonly YearbookUrlResource[];
  readonly open_source_datasets: readonly YearbookUrlResource[];
  readonly commercial_closed_note: readonly YearbookUrlResource[];
}
