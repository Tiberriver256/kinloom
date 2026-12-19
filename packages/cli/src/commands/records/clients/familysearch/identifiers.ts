import { assertSafeUrl, SsrfBlockedError } from '../../runtime/http.js';
import { collapseWhitespace, loadHtml } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchEnv,
  FamilySearchError,
} from './types.js';

export const PID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{3}$/;

const BARE_RECORD_ID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{3,4}$/;

export const ARK_RE = /^ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+$/;

export const ANY_ARK_RE = /(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)/;

export const IMAGE_ARK_RE = /(ark:\/61903\/3:1:[A-Za-z0-9._-]+)/;

export const TREE_PERSON_URL_PID_RE =
  /\/(?:platform\/tree\/persons|service\/tree\/tree-data\/v\d+\/person|tree\/person\/(?:details|vitals|sources|memories|collaborate))\/([A-Za-z0-9]{4}-[A-Za-z0-9]{3})(?:\/|$|\?)/i;

const SSN_VALUE_RE = /^(?:\d{3}[-\s]\d{2}[-\s]\d{4}|\d{9})$/;

const NUMIDENT_SSN_VALUE_RE = /^NUMIDENT\s*:\s*\d{3}-?\d{2}-?\d{4}$/i;

const EMBEDDED_NUMIDENT_SSN_RE = /\bNUMIDENT\s*:\s*\d{3}-?\d{2}-?\d{4}\b/gi;

const EMBEDDED_DASHED_SSN_RE = /(?<![\d-])\d{3}-\d{2}-\d{4}(?![\d-])/g;

export function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = collapseWhitespace(value);
  return cleaned.length > 0 ? cleaned : null;
}

export function readRecord(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}

export function readRecordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const item of value) {
    if (isPlainRecord(item)) {
      out.push(item);
    }
  }
  return out;
}

export function readLocalizedText(value: unknown): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    return direct;
  }
  for (const item of readRecordArray(value)) {
    const candidate = readNonEmptyString(item['value']);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

export function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const BLOCK_HTML_TAGS = new Set(['br', 'p', 'div', 'li']);

export function stripHtmlTags(raw: string): string {
  const $ = loadHtml(`<body>${raw}</body>`);
  const chunks: string[] = [];
  const rootContents = $('body').contents();
  const collectText = (nodes: typeof rootContents): void => {
    nodes.each((_idx, node) => {
      if (node.type === 'text') {
        if (node.data) {
          chunks.push(node.data);
        }
        return;
      }
      if (node.type === 'tag' || node.type === 'script' || node.type === 'style') {
        const isBlock = BLOCK_HTML_TAGS.has(node.name.toLowerCase());
        if (isBlock) {
          chunks.push(' ');
        }
        if (node.children.length > 0) {
          collectText($(node).contents());
        }
        if (isBlock) {
          chunks.push(' ');
        }
      }
    });
  };
  collectText(rootContents);
  return collapseWhitespace(chunks.join(''));
}

export function cleanCitationText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = stripHtmlTags(raw);
  return cleaned.length > 0 ? cleaned : null;
}

export function shortFactType(rawType: string): string {
  const trimmed = rawType.trim();
  if (/^data:[^,]*,/i.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',');
    const payload = trimmed.slice(commaIdx + 1);
    let decoded: string;
    try {
      decoded = decodeURIComponent(payload);
    } catch {
      decoded = payload;
    }
    const cleaned = collapseWhitespace(decoded);
    return cleaned || 'Fact';
  }
  const slashIdx = trimmed.lastIndexOf('/');
  const tail = slashIdx === -1 ? trimmed : trimmed.slice(slashIdx + 1);
  return tail || 'Fact';
}

export function assertAllowedFamilySearchUrl(rawUrl: string): URL {
  try {
    return assertSafeUrl(rawUrl, FAMILYSEARCH_URL_POLICY);
  } catch (err: unknown) {
    if (err instanceof SsrfBlockedError) {
      throw new FamilySearchError('UNSUPPORTED_HOST', err.message, { exitCode: 2 });
    }
    throw err;
  }
}

export function extractPidFromCandidate(raw: unknown): string | null {
  const cleaned = readNonEmptyString(raw);
  if (!cleaned) {
    return null;
  }
  const upper = cleaned.toUpperCase();
  if (PID_RE.test(upper)) {
    return upper;
  }
  const urlMatch = TREE_PERSON_URL_PID_RE.exec(cleaned);
  if (urlMatch?.[1]) {
    return urlMatch[1].toUpperCase();
  }
  return null;
}

export function extractForwardedPersonPid(options: {
  readonly requestedPid: string;
  readonly forwardedIdHeader?: string | null | undefined;
  readonly locationHeader?: string | null | undefined;
  readonly responseUrl?: string | null | undefined;
  readonly payload?: unknown;
}): string | null {
  const requested = options.requestedPid.trim().toUpperCase();
  const check = (candidate: unknown): string | null => {
    const extracted = extractPidFromCandidate(candidate);
    return extracted && extracted !== requested ? extracted : null;
  };

  for (const direct of [options.forwardedIdHeader, options.locationHeader, options.responseUrl]) {
    const found = check(direct);
    if (found) {
      return found;
    }
  }

  const root = readRecord(options.payload);
  if (!root) {
    return null;
  }

  const persons = readRecordArray(root['persons']);
  if (persons.length > 0) {
    if (persons.some((person) => extractPidFromCandidate(person['id']) === requested)) {
      return null;
    }
    const surviving = check(persons[0]?.['id']);
    if (surviving) {
      return surviving;
    }
  }

  const data = readRecord(root['data']);
  const personObj = readRecord(root['person']) ?? (data ? readRecord(data['person']) : null);
  for (const container of [root, data, personObj]) {
    if (!container) {
      continue;
    }
    for (const key of ['forwardedId', 'survivingPersonId', 'redirectedTo', 'targetId', 'personId', 'id']) {
      const found = check(container[key]);
      if (found) {
        return found;
      }
    }
    const links = readRecord(container['links']);
    if (links) {
      for (const rel of ['person', 'self', 'canonical']) {
        const found = check(readLinkHref(links, rel));
        if (found) {
          return found;
        }
      }
    }
  }

  return null;
}

export function validatePid(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const match =
      /\/tree\/person\/(?:details|sources|memories|collaborate|vitals)\/([A-Za-z0-9]{4}-[A-Za-z0-9]{3})(?:\/|$)/i.exec(
        parsed.pathname
      );
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Could not extract a FamilySearch PID (XXXX-XXX) from URL '${raw}'.`,
      { exitCode: 2 }
    );
  }

  const upper = trimmed.toUpperCase();
  if (!PID_RE.test(upper)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch PID '${raw}'. Expected format XXXX-XXX (for example, KWC1-234).`,
      { exitCode: 2 }
    );
  }
  return upper;
}

export function parseArkOrUrl(
  raw: string,
  env: FamilySearchEnv = 'production'
): { readonly ark: string; readonly canonicalUrl: string } {
  const trimmed = raw.trim();
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = assertAllowedFamilySearchUrl(trimmed);
    const stripped = parsed.pathname.replace(/^\/+/, '');
    const arkMatch = /(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)/.exec(stripped);
    if (!arkMatch?.[1]) {
      throw new FamilySearchError(
        'INVALID_IDENTIFIER',
        `URL '${raw}' does not contain a valid FamilySearch ARK (ark:/61903/...).`,
        { exitCode: 2 }
      );
    }
    return {
      ark: arkMatch[1],
      canonicalUrl: `${webOrigin}/${arkMatch[1]}`,
    };
  }

  const normalized = trimmed.replace(/^\/+/, '');
  if (!ARK_RE.test(normalized)) {
    throw new FamilySearchError(
      'INVALID_IDENTIFIER',
      `Invalid FamilySearch ARK '${raw}'. Expected format ark:/61903/1:1:ABCD-1234 or a FamilySearch ARK URL.`,
      { exitCode: 2 }
    );
  }
  return {
    ark: normalized,
    canonicalUrl: `${webOrigin}/${normalized}`,
  };
}

export function parseRecordTarget(
  raw: string,
  env: FamilySearchEnv = 'production'
): { readonly ark: string; readonly canonicalUrl: string } {
  const trimmed = raw.trim();
  const upper = trimmed.toUpperCase();
  if (BARE_RECORD_ID_RE.test(upper)) {
    const ark = `ark:/61903/1:1:${upper}`;
    const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
    return {
      ark,
      canonicalUrl: `${webOrigin}/${ark}`,
    };
  }
  const parsed = parseArkOrUrl(raw, env);
  if (/^ark:\/61903\/3:1:/i.test(parsed.ark)) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot read record '${parsed.ark}': FamilySearch 3:1 ARKs are digitized record image pages (record.image_url). Use 'kinloom familysearch download ${parsed.ark} --out <PATH>' to download a viewable scan, or pass a bare record ID (e.g. ABCD-1234) or persona/record ARK (ark:/61903/1:1:... or ark:/61903/1:2:...) to 'record'.`,
      { exitCode: 2 }
    );
  }
  return parsed;
}

export function buildRecordRequestUrl(ark: string, origin: string): string {
  const personaMatch = /^ark:\/61903\/1:1:([A-Za-z0-9._-]+)$/.exec(ark);
  if (personaMatch?.[1]) {
    return `${origin}/platform/records/personas/${encodeURIComponent(personaMatch[1])}`;
  }
  return `${origin}/${ark}`;
}

export const COMPOUND_DGS_SUFFIX_RE = /^(\d{5,12})(?:_[A-Za-z0-9-]+)+$/;

export const DGS_CHILD_NAME_RE = /^(\d{1,12})_(\d+)$/;

export function normalizeDgsNumber(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{1,9}$/.test(trimmed)) {
    return trimmed.padStart(9, '0');
  }
  if (/^\d{10,12}$/.test(trimmed)) {
    return trimmed;
  }
  const compoundMatch = COMPOUND_DGS_SUFFIX_RE.exec(trimmed);
  if (compoundMatch?.[1]) {
    const digits = compoundMatch[1];
    return digits.length <= 9 ? digits.padStart(9, '0') : digits;
  }
  return trimmed;
}

export function extractArkFromText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const match = ANY_ARK_RE.exec(raw);
  return match?.[1] ?? null;
}

export function isSensitiveSsnValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  if (SSN_VALUE_RE.test(trimmed) || NUMIDENT_SSN_VALUE_RE.test(trimmed)) {
    return true;
  }
  const parts = trimmed
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return (
    parts.length > 1 && parts.every((part) => SSN_VALUE_RE.test(part) || NUMIDENT_SSN_VALUE_RE.test(part))
  );
}

export function containsEmbeddedSsn(raw: string): boolean {
  EMBEDDED_NUMIDENT_SSN_RE.lastIndex = 0;
  if (EMBEDDED_NUMIDENT_SSN_RE.test(raw)) {
    return true;
  }
  EMBEDDED_DASHED_SSN_RE.lastIndex = 0;
  return EMBEDDED_DASHED_SSN_RE.test(raw);
}

export function scrubSsnText(raw: string): string {
  return raw.replace(EMBEDDED_NUMIDENT_SSN_RE, '[REDACTED]').replace(EMBEDDED_DASHED_SSN_RE, '[REDACTED]');
}

export function scrubNullableSsnText(raw: string | null): string | null {
  return raw === null ? null : scrubSsnText(raw);
}

export function readLinkHref(links: Record<string, unknown> | null, key: string): string | null {
  if (!links) {
    return null;
  }
  const linkObj = readRecord(links[key]);
  const href = linkObj ? readNonEmptyString(linkObj['href']) : null;
  return href && /^https?:\/\//i.test(href) ? href : null;
}

export function extractPersistentIdentifiers(desc: Record<string, unknown>): string[] {
  const identifiers = readRecord(desc['identifiers']);
  if (!identifiers) {
    return [];
  }
  const raw = identifiers['http://gedcomx.org/Persistent'];
  if (typeof raw === 'string') {
    const cleaned = readNonEmptyString(raw);
    return cleaned ? [cleaned] : [];
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    const cleaned = readNonEmptyString(item);
    if (cleaned) {
      out.push(cleaned);
    }
  }
  return out;
}

export function extractAllIdentifierStrings(container: Record<string, unknown>): string[] {
  const identifiers = readRecord(container['identifiers']);
  if (!identifiers) {
    return [];
  }
  const out: string[] = [];
  for (const raw of Object.values(identifiers)) {
    if (typeof raw === 'string') {
      const cleaned = readNonEmptyString(raw);
      if (cleaned && !isSensitiveSsnValue(cleaned) && !containsEmbeddedSsn(cleaned)) {
        out.push(cleaned);
      }
    } else if (Array.isArray(raw)) {
      for (const item of raw) {
        const cleaned = readNonEmptyString(item);
        if (cleaned && !isSensitiveSsnValue(cleaned) && !containsEmbeddedSsn(cleaned)) {
          out.push(cleaned);
        }
      }
    }
  }
  return out;
}

const BARE_IMAGE_ARK_PARAM_RE = /(?:^|[?&])(?:arkName|imageArk|ark)=(3:1:[A-Za-z0-9._-]+)/i;

function extractImageArkFromText(text: string): string | null {
  const direct = IMAGE_ARK_RE.exec(text);
  if (direct?.[1]) {
    return direct[1];
  }
  const paramMatch = BARE_IMAGE_ARK_PARAM_RE.exec(text);
  if (paramMatch?.[1]) {
    return `ark:/61903/${paramMatch[1]}`;
  }
  return null;
}

export function extractImageArkFromCandidate(candidate: string | null | undefined): string | null {
  if (!candidate) {
    return null;
  }
  const direct = extractImageArkFromText(candidate);
  if (direct) {
    return direct;
  }
  if (candidate.includes('%')) {
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded !== candidate) {
        return extractImageArkFromText(decoded);
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function extractImageArkFromFields(rawFields: unknown): string | null {
  for (const field of readRecordArray(rawFields)) {
    for (const val of readRecordArray(field['values'])) {
      for (const candidate of [readNonEmptyString(val['resource']), readNonEmptyString(val['text'])]) {
        const found = extractImageArkFromCandidate(candidate);
        if (found) {
          return found;
        }
      }
    }
  }
  return null;
}

export function extractImageArkFromLinks(container: Record<string, unknown>): string | null {
  const links = readRecord(container['links']);
  if (links) {
    for (const preferredKey of ['image', 'digital-artifact', 'record']) {
      const linkObj = readRecord(links[preferredKey]);
      const found = extractImageArkFromCandidate(linkObj ? readNonEmptyString(linkObj['href']) : null);
      if (found) {
        return found;
      }
    }
    for (const linkVal of Object.values(links)) {
      const linkObj = readRecord(linkVal);
      const found = extractImageArkFromCandidate(linkObj ? readNonEmptyString(linkObj['href']) : null);
      if (found) {
        return found;
      }
    }
  }
  for (const linkItem of readRecordArray(container['link'])) {
    const found = extractImageArkFromCandidate(readNonEmptyString(linkItem['href']));
    if (found) {
      return found;
    }
  }
  return null;
}

export function extractImageArkFromSourceDescription(sd: Record<string, unknown>): string | null {
  const about = readNonEmptyString(sd['about']);
  const persistentIds = extractPersistentIdentifiers(sd);
  const allIds = extractAllIdentifierStrings(sd);
  const descriptor = readRecord(sd['descriptor']);
  const descriptorResource = descriptor ? readNonEmptyString(descriptor['resource']) : null;

  for (const candidate of [about, ...persistentIds, ...allIds, descriptorResource]) {
    const found = extractImageArkFromCandidate(candidate);
    if (found) {
      return found;
    }
  }
  return extractImageArkFromLinks(sd) ?? extractImageArkFromFields(sd['fields']);
}
