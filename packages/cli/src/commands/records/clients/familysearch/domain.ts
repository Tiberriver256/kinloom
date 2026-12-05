import { assertSafeUrl, SsrfBlockedError } from '../../runtime/http.js';
import { collapseWhitespace } from '../../runtime/parse.js';
import { detectBotChallengeHtml, isPlainRecord } from '../../runtime/primitives.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_URL_POLICY,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchMemoryType,
  type FamilySearchUserSummary,
  type FsAncestryEntry,
  type FsAncestryResult,
  type FsCatalogItem,
  type FsCatalogParams,
  type FsCatalogResult,
  type FsFactSummary,
  type FsMemoriesResult,
  type FsMemoryItem,
  type FsPersonResult,
  type FsRecordPerson,
  type FsRecordResult,
  type FsRelatedPerson,
  type FsSearchHit,
  type FsSearchParams,
  type FsSearchResult,
  type FsSourceItem,
  type FsSourcesResult,
} from './types.js';

const PID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{3}$/;
const ARK_RE = /^ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+$/;
const IDENT_HOSTS = new Set([
  'ident.familysearch.org',
  'identbeta.familysearch.org',
  'identint.familysearch.org',
]);

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = collapseWhitespace(value);
  return cleaned.length > 0 ? cleaned : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return isPlainRecord(value) ? value : null;
}

function readRecordArray(value: unknown): Record<string, unknown>[] {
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

function readLocalizedText(value: unknown): string | null {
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

function shortFactType(rawType: string): string {
  const trimmed = rawType.trim();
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

export function detectFamilySearchChallenge(html: string, headers?: Headers): boolean {
  if (headers) {
    if ((headers.get('cf-mitigated') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
    if ((headers.get('x-amzn-waf-action') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
  }
  if (detectBotChallengeHtml(html)) {
    return true;
  }
  const sample = html.slice(0, 8192).toLowerCase();
  return (
    sample.includes('pardon our interruption') ||
    sample.includes('visid_incap') ||
    sample.includes('_incapsula_resource') ||
    sample.includes('incap_ses')
  );
}

export function detectFamilySearchLoginRedirect(url: string, html?: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (IDENT_HOSTS.has(host)) {
      return true;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.startsWith('/auth/') || lowerPath.startsWith('/cis-web/oauth2/')) {
      return true;
    }
  } catch {
    // Non-URL input falls through to HTML inspection.
  }

  if (html) {
    const sample = html.slice(0, 8192).toLowerCase();
    if (
      sample.includes('ident.familysearch.org/cis-web/oauth2') ||
      (sample.includes('<title>sign in') && sample.includes('familysearch'))
    ) {
      return true;
    }
  }
  return false;
}

export function buildPersonWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/details/${encodeURIComponent(pid)}`;
}

export function buildSourcesWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/sources/${encodeURIComponent(pid)}`;
}

export function buildAncestryWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/pedigree/landscape/${encodeURIComponent(pid)}`;
}

export function buildMemoriesWebUrl(env: FamilySearchEnv, pid: string): string {
  return `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/tree/person/memories/${encodeURIComponent(pid)}`;
}

function escapeGedcomXTerm(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').trim();
}

export function buildGedcomXSearchQuery(params: FsSearchParams): string {
  const clauses: string[] = [];
  if (params.given?.trim()) {
    clauses.push(`givenName:"${escapeGedcomXTerm(params.given)}"`);
  }
  if (params.surname?.trim()) {
    clauses.push(`surname:"${escapeGedcomXTerm(params.surname)}"`);
  }
  if (params.birthPlace?.trim()) {
    clauses.push(`birthLikePlace:"${escapeGedcomXTerm(params.birthPlace)}"`);
  }
  if (params.birthYear?.trim()) {
    const y = params.birthYear.trim();
    clauses.push(`birthLikeDate.from:+${y}`);
    clauses.push(`birthLikeDate.to:+${y}`);
  }
  if (params.deathYear?.trim()) {
    const y = params.deathYear.trim();
    clauses.push(`deathLikeDate.from:+${y}`);
    clauses.push(`deathLikeDate.to:+${y}`);
  }
  if (params.collection?.trim()) {
    clauses.push(`collectionId:${params.collection.trim()}`);
  }
  if (params.query?.trim()) {
    clauses.push(params.query.trim());
  }
  return clauses.join(' ').trim();
}

export function buildSearchWebUrl(env: FamilySearchEnv, params: FsSearchParams): string {
  const pathSegment = params.scope === 'tree' ? 'tree' : 'record';
  const qs = new URLSearchParams();
  if (params.given?.trim()) qs.set('q.givenName', params.given.trim());
  if (params.surname?.trim()) qs.set('q.surname', params.surname.trim());
  if (params.birthPlace?.trim()) qs.set('q.birthLikePlace', params.birthPlace.trim());
  if (params.birthYear?.trim()) {
    qs.set('q.birthLikeDate.from', params.birthYear.trim());
    qs.set('q.birthLikeDate.to', params.birthYear.trim());
  }
  if (params.deathYear?.trim()) {
    qs.set('q.deathLikeDate.from', params.deathYear.trim());
    qs.set('q.deathLikeDate.to', params.deathYear.trim());
  }
  if (params.collection?.trim()) qs.set('f.collectionId', params.collection.trim());
  if (params.query?.trim()) qs.set('q.any', params.query.trim());
  const encoded = qs.toString();
  const base = `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/search/${pathSegment}/results`;
  return encoded ? `${base}?${encoded}` : base;
}

export function buildCatalogWebUrl(env: FamilySearchEnv, params: FsCatalogParams): string {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  if (params.wiki) {
    const searchTerms = [params.query, params.place, params.surname, params.author]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(' ')
      .trim();
    return `${webOrigin}/en/wiki/index.php?${new URLSearchParams({ search: searchTerms }).toString()}`;
  }
  const qs = new URLSearchParams();
  if (params.query?.trim()) qs.set('query', params.query.trim());
  if (params.place?.trim()) qs.set('place', params.place.trim());
  if (params.surname?.trim()) qs.set('surname', params.surname.trim());
  if (params.author?.trim()) qs.set('author', params.author.trim());
  return `${webOrigin}/search/catalog/results?${qs.toString()}`;
}

export function normalizeMemoryType(
  rawResourceType: string | null,
  contentType: string | null
): FamilySearchMemoryType {
  const combined = `${rawResourceType ?? ''} ${contentType ?? ''}`.toLowerCase();
  if (combined.includes('audio') || combined.includes('mp3') || combined.includes('wav')) {
    return 'audio';
  }
  if (combined.includes('story') || combined.includes('text/plain') || combined.includes('text/html')) {
    return 'story';
  }
  if (combined.includes('document') || combined.includes('pdf') || combined.includes('application/')) {
    return 'document';
  }
  return 'photo';
}

function extractPersonName(person: Record<string, unknown>): string {
  const display = readRecord(person['display']);
  const displayName = display ? readNonEmptyString(display['name']) : null;
  if (displayName) {
    return displayName;
  }
  for (const nameObj of readRecordArray(person['names'])) {
    for (const form of readRecordArray(nameObj['nameForms'])) {
      const fullText = readNonEmptyString(form['fullText']);
      if (fullText) {
        return fullText;
      }
    }
  }
  return '(unknown name)';
}

function extractPersonGender(person: Record<string, unknown>): string | null {
  const display = readRecord(person['display']);
  const displayGender = display ? readNonEmptyString(display['gender']) : null;
  if (displayGender) {
    return displayGender;
  }
  const gender = readRecord(person['gender']);
  const rawType = gender ? readNonEmptyString(gender['type']) : null;
  return rawType ? shortFactType(rawType) : null;
}

function extractFacts(person: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  for (const rawFact of readRecordArray(person['facts'])) {
    const rawType = readNonEmptyString(rawFact['type']) ?? 'Fact';
    const dateObj = readRecord(rawFact['date']);
    const placeObj = readRecord(rawFact['place']);
    const date = dateObj
      ? (readNonEmptyString(dateObj['original']) ?? readNonEmptyString(dateObj['formal']))
      : null;
    const place = placeObj ? readNonEmptyString(placeObj['original']) : null;
    const value = readNonEmptyString(rawFact['value']);
    facts.push({ type: shortFactType(rawType), date, place, value });
  }
  return facts;
}

function extractVital(
  person: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  kind: 'birth' | 'death'
): { readonly date: string | null; readonly place: string | null } {
  const display = readRecord(person['display']);
  const displayDate = display ? readNonEmptyString(display[`${kind}Date`]) : null;
  const displayPlace = display ? readNonEmptyString(display[`${kind}Place`]) : null;
  const matchingFact = facts.find((f) => f.type.toLowerCase() === kind);
  return {
    date: displayDate ?? matchingFact?.date ?? null,
    place: displayPlace ?? matchingFact?.place ?? null,
  };
}

function extractResourceId(ref: unknown): string | null {
  const rec = readRecord(ref);
  if (!rec) {
    return null;
  }
  const resourceId = readNonEmptyString(rec['resourceId']);
  if (resourceId) {
    return resourceId.toUpperCase();
  }
  const resource = readNonEmptyString(rec['resource']);
  if (!resource) {
    return null;
  }
  const match = /([A-Za-z0-9]{4}-[A-Za-z0-9]{3})$/.exec(resource);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function normalizeCurrentUser(payload: unknown): FamilySearchUserSummary {
  const root = readRecord(payload);
  if (!root) {
    return {};
  }
  const users = readRecordArray(root['users']);
  const data = readRecord(root['data']);
  const first = users[0] ?? readRecord(data?.['user']) ?? data ?? readRecord(root['user']) ?? root;
  return {
    id: readNonEmptyString(first['id']) ?? readNonEmptyString(first['cisId']) ?? undefined,
    contact_name:
      readNonEmptyString(first['contactName']) ?? readNonEmptyString(first['displayName']) ?? undefined,
    person_id: readNonEmptyString(first['personId'])?.toUpperCase() ?? undefined,
  };
}

export function normalizePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  if (persons.length === 0) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const nameByPid = new Map<string, string>();
  for (const p of persons) {
    const id = readNonEmptyString(p['id'])?.toUpperCase();
    if (id) {
      nameByPid.set(id, extractPersonName(p));
    }
  }

  const target = persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === pid) ?? persons[0];
  if (!target) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const targetPid = readNonEmptyString(target['id'])?.toUpperCase() ?? pid;
  const display = readRecord(target['display']);
  const living = target['living'] === true;
  const facts = extractFacts(target);
  const birth = extractVital(target, facts, 'birth');
  const death = extractVital(target, facts, 'death');

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsRelatedPerson>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  const addRel = (
    map: Map<string, FsRelatedPerson>,
    relPid: string | null,
    relationship: 'parent' | 'spouse' | 'child'
  ): void => {
    if (!relPid || relPid === targetPid || map.has(relPid)) {
      return;
    }
    map.set(relPid, { pid: relPid, name: nameByPid.get(relPid) ?? null, relationship });
  };

  for (const rel of root ? readRecordArray(root['childAndParentsRelationships']) : []) {
    const childPid = extractResourceId(rel['child']);
    const parent1Pid = extractResourceId(rel['parent1']) ?? extractResourceId(rel['father']);
    const parent2Pid = extractResourceId(rel['parent2']) ?? extractResourceId(rel['mother']);
    if (childPid === targetPid) {
      addRel(parentsMap, parent1Pid, 'parent');
      addRel(parentsMap, parent2Pid, 'parent');
    }
    if (parent1Pid === targetPid || parent2Pid === targetPid) {
      addRel(childrenMap, childPid, 'child');
    }
  }

  for (const rel of root ? readRecordArray(root['relationships']) : []) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractResourceId(rel['person1']);
    const p2 = extractResourceId(rel['person2']);
    if (type.includes('couple')) {
      if (p1 === targetPid) addRel(spousesMap, p2, 'spouse');
      if (p2 === targetPid) addRel(spousesMap, p1, 'spouse');
    } else if (type.includes('parentchild')) {
      if (p2 === targetPid) addRel(parentsMap, p1, 'parent');
      if (p1 === targetPid) addRel(childrenMap, p2, 'child');
    }
  }

  return {
    ok: true,
    pid: targetPid,
    name: extractPersonName(target),
    gender: extractPersonGender(target),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan: display ? readNonEmptyString(display['lifespan']) : null,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

export function normalizeSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const items: FsSourceItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']) ?? `src-${items.length + 1}`;
    const about = readNonEmptyString(desc['about']);
    const title = readLocalizedText(desc['titles']) ?? '(untitled source)';
    const citation = readLocalizedText(desc['citations']);
    if (about === `#${pid}` && !citation && title === '(untitled source)') {
      continue;
    }
    const notes: string[] = [];
    for (const note of readRecordArray(desc['notes'])) {
      const text = readNonEmptyString(note['text']);
      if (text) {
        notes.push(text);
      }
    }
    const attribution = readRecord(desc['attribution']);
    const modifiedRaw = attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    items.push({
      id,
      title,
      citation,
      url: about && /^https?:\/\//i.test(about) ? about : null,
      notes,
      modified,
    });
  }

  return {
    ok: true,
    pid,
    total: items.length,
    sources: items.slice(0, limit),
    url: buildSourcesWebUrl(env, pid),
    transport,
  };
}

export function normalizeAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  const ancestors: FsAncestryEntry[] = [];

  for (const person of persons) {
    const personPid = readNonEmptyString(person['id'])?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascRaw = display?.['ascendancyNumber'];
    const ascNum =
      typeof ascRaw === 'number'
        ? ascRaw
        : typeof ascRaw === 'string' && /^\d+$/.test(ascRaw.trim())
          ? Number.parseInt(ascRaw.trim(), 10)
          : null;
    const generation = ascNum !== null && ascNum >= 1 ? Math.floor(Math.log2(ascNum)) + 1 : null;
    const facts = extractFacts(person);
    const birth = extractVital(person, facts, 'birth');
    const death = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractPersonName(person),
      living: person['living'] === true,
      lifespan: display ? readNonEmptyString(display['lifespan']) : null,
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      url: buildPersonWebUrl(env, personPid),
    });
  }

  ancestors.sort((a, b) => (a.ascendancy_number ?? 999_999) - (b.ascendancy_number ?? 999_999));
  const containsLiving = ancestors.some((a) => a.living);

  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

export function normalizeMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const allItems: FsMemoryItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (!id) {
      continue;
    }
    const contentType = readNonEmptyString(desc['mediaType']);
    const resourceType = readNonEmptyString(desc['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(desc['links']);
    const memoryLink = links ? readRecord(links['memory']) : null;
    const artifactLink = links ? readRecord(links['artifact']) : null;
    const aboutUrl = readNonEmptyString(desc['about']);
    const artifactUrl =
      (artifactLink ? readNonEmptyString(artifactLink['href']) : null) ??
      (aboutUrl && /^https?:\/\//i.test(aboutUrl) ? aboutUrl : null);
    const pageUrl =
      (memoryLink ? readNonEmptyString(memoryLink['href']) : null) ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(desc['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      description: readLocalizedText(desc['descriptions']),
    });
  }

  const filtered =
    filterType === 'all' ? allItems : allItems.filter((item) => item.media_type === filterType);

  return {
    ok: true,
    pid,
    filter_type: filterType,
    total: filtered.length,
    memories: filtered.slice(0, limit),
    url: buildMemoriesWebUrl(env, pid),
    transport,
  };
}

export function extractArtifactUrlFromMemoryPayload(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const descriptions = readRecordArray(root['sourceDescriptions']);
  const first = descriptions[0] ?? root;
  const links = readRecord(first['links']);
  const artifact = links ? readRecord(links['artifact']) : null;
  const href = artifact ? readNonEmptyString(artifact['href']) : null;
  if (href && /^https?:\/\//i.test(href)) {
    return href;
  }
  const about = readNonEmptyString(first['about']);
  return about && /^https?:\/\//i.test(about) ? about : null;
}

export function normalizeSearchResponse(
  payload: unknown,
  params: FsSearchParams,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSearchResult {
  const root = readRecord(payload);
  const entries = root ? readRecordArray(root['entries']) : [];
  const totalRaw = root?.['results'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : entries.length;
  const hits: FsSearchHit[] = [];

  for (const entry of entries.slice(0, params.limit)) {
    const content = readRecord(entry['content']);
    const gedcomx = content ? readRecord(content['gedcomx']) : null;
    const persons = gedcomx ? readRecordArray(gedcomx['persons']) : [];
    const primary = persons.find((p) => p['principal'] === true) ?? persons[0];
    const facts = primary ? extractFacts(primary) : [];
    const birth = primary ? extractVital(primary, facts, 'birth') : { date: null, place: null };
    const death = primary ? extractVital(primary, facts, 'death') : { date: null, place: null };
    const entryId =
      readNonEmptyString(entry['id']) ??
      (primary ? readNonEmptyString(primary['id']) : null) ??
      `hit-${hits.length + 1}`;
    const links = readRecord(entry['links']);
    const personLink = links ? (readRecord(links['person']) ?? readRecord(links['record'])) : null;
    const linkHref = personLink ? readNonEmptyString(personLink['href']) : null;
    const arkMatch = /(ark:\/61903\/[0-9]+:[0-9]+:[A-Za-z0-9._-]+)/.exec(`${entryId} ${linkHref ?? ''}`);
    const ark = arkMatch?.[1] ?? null;
    const scoreRaw = entry['score'];
    const score = typeof scoreRaw === 'number' && Number.isFinite(scoreRaw) ? scoreRaw : null;

    let collectionId: string | null = null;
    const sourceDescs = gedcomx ? readRecordArray(gedcomx['sourceDescriptions']) : [];
    for (const sd of sourceDescs) {
      const comp = readRecord(sd['componentOf']);
      const compDesc = comp ? readNonEmptyString(comp['description']) : null;
      const colMatch = /collections\/(\d+)/.exec(compDesc ?? '');
      if (colMatch?.[1]) {
        collectionId = colMatch[1];
        break;
      }
    }

    const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
    const resolvedUrl =
      linkHref ??
      (ark
        ? `${webOrigin}/${ark}`
        : params.scope === 'tree' && PID_RE.test(entryId.toUpperCase())
          ? buildPersonWebUrl(env, entryId.toUpperCase())
          : null);

    hits.push({
      id: entryId,
      score,
      name: primary ? extractPersonName(primary) : (readNonEmptyString(entry['title']) ?? '(untitled hit)'),
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      collection_id: collectionId,
      ark,
      url: resolvedUrl,
      snippet: readNonEmptyString(entry['title']),
    });
  }

  return {
    ok: true,
    scope: params.scope,
    query_summary: buildGedcomXSearchQuery(params),
    total,
    hits,
    web_url: buildSearchWebUrl(env, params),
    transport,
  };
}

export function normalizeRecordResponse(
  payload: unknown,
  ark: string,
  canonicalUrl: string,
  transport: FamilySearchAuthMode
): FsRecordResult {
  const root = readRecord(payload);
  if (!root) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch record ${ark} returned empty JSON.`);
  }

  const descriptions = readRecordArray(root['sourceDescriptions']);
  const primaryDesc = descriptions[0];
  const title = (primaryDesc ? readLocalizedText(primaryDesc['titles']) : null) ?? ark;
  const citation = primaryDesc ? readLocalizedText(primaryDesc['citations']) : null;

  let collectionId: string | null = null;
  let imageUrl: string | null = null;
  for (const desc of descriptions) {
    const comp = readRecord(desc['componentOf']);
    const compRef = comp ? readNonEmptyString(comp['description']) : null;
    const colMatch = /collections\/(\d+)/.exec(compRef ?? '');
    if (colMatch?.[1] && !collectionId) {
      collectionId = colMatch[1];
    }
    const links = readRecord(desc['links']);
    const imgLink = links ? (readRecord(links['image']) ?? readRecord(links['digital-artifact'])) : null;
    const imgHref = imgLink ? readNonEmptyString(imgLink['href']) : null;
    if (imgHref && !imageUrl) {
      imageUrl = imgHref;
    }
  }

  const persons: FsRecordPerson[] = [];
  for (const rawPerson of readRecordArray(root['persons'])) {
    const id = readNonEmptyString(rawPerson['id']) ?? `p-${persons.length + 1}`;
    persons.push({
      id,
      name: extractPersonName(rawPerson),
      role: rawPerson['principal'] === true ? 'principal' : null,
      gender: extractPersonGender(rawPerson),
      facts: extractFacts(rawPerson),
    });
  }

  return {
    ok: true,
    ark,
    title,
    collection_id: collectionId,
    citation,
    persons,
    image_url: imageUrl,
    url: canonicalUrl,
    transport,
  };
}

export function normalizeCatalogResponse(
  payload: unknown,
  params: FsCatalogParams,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode | 'public'
): FsCatalogResult {
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const root = readRecord(payload);
  const querySummary = [params.query, params.place, params.surname, params.author]
    .filter((v): v is string => Boolean(v?.trim()))
    .join(' | ');

  if (params.wiki) {
    const queryObj = root ? readRecord(root['query']) : null;
    const searchInfo = queryObj ? readRecord(queryObj['searchinfo']) : null;
    const rawHits = queryObj ? readRecordArray(queryObj['search']) : [];
    const totalRaw = searchInfo?.['totalhits'];
    const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : rawHits.length;
    const items: FsCatalogItem[] = rawHits.slice(0, params.limit).map((hit, idx) => {
      const title = readNonEmptyString(hit['title']) ?? `Wiki Article ${idx + 1}`;
      const pageId =
        typeof hit['pageid'] === 'number'
          ? String(hit['pageid'])
          : (readNonEmptyString(hit['pageid']) ?? String(idx + 1));
      const rawSnippet = readNonEmptyString(hit['snippet']);
      const cleanSnippet = rawSnippet ? collapseWhitespace(rawSnippet.replace(/<[^>]+>/g, ' ')) : null;
      return {
        id: pageId,
        kind: 'wiki',
        title,
        author: null,
        place: params.place?.trim() || null,
        url: `${webOrigin}/en/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`,
        summary: cleanSnippet,
      };
    });

    return {
      ok: true,
      mode: 'wiki',
      query_summary: querySummary,
      total,
      items,
      web_url: buildCatalogWebUrl(env, params),
      transport,
    };
  }

  const rawEntries = root
    ? readRecordArray(root['entries'] ?? root['hits'] ?? root['results'] ?? root['docs'])
    : [];
  const totalRaw = root?.['total'] ?? root?.['results'] ?? root?.['count'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : rawEntries.length;
  const items: FsCatalogItem[] = rawEntries.slice(0, params.limit).map((entry, idx) => {
    const id = readNonEmptyString(entry['id']) ?? readNonEmptyString(entry['titleno']) ?? `cat-${idx + 1}`;
    const title = readNonEmptyString(entry['title']) ?? '(untitled catalog entry)';
    const author = readNonEmptyString(entry['author']);
    const place = readNonEmptyString(entry['place']) ?? readNonEmptyString(entry['locality']);
    const rawUrl = readNonEmptyString(entry['url']);
    const url =
      rawUrl && /^https?:\/\//i.test(rawUrl)
        ? rawUrl
        : `${webOrigin}/search/catalog/${encodeURIComponent(id)}`;
    const summary = readNonEmptyString(entry['summary']) ?? readNonEmptyString(entry['description']);
    return {
      id,
      kind: 'catalog',
      title,
      author,
      place,
      url,
      summary,
    };
  });

  return {
    ok: true,
    mode: 'catalog',
    query_summary: querySummary,
    total,
    items,
    web_url: buildCatalogWebUrl(env, params),
    transport,
  };
}

const DATE_TEXT_KEYS = [
  'originalText',
  'original',
  'localizedText',
  'localized',
  'formal',
  'text',
  'value',
] as const;

const PLACE_TEXT_KEYS = ['originalText', 'original', 'localizedText', 'localized', 'text', 'value'] as const;

function readFlexibleText(value: unknown, keys: readonly string[]): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    return direct;
  }
  const rec = readRecord(value);
  if (!rec) {
    return null;
  }
  for (const key of keys) {
    const candidate = readNonEmptyString(rec[key]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

function normalizeGenderLabel(raw: unknown): string | null {
  const rec = readRecord(raw);
  const str = readNonEmptyString(rec ? rec['type'] : raw);
  if (!str) {
    return null;
  }
  const short = shortFactType(str);
  const lower = short.toLowerCase();
  if (lower === 'male') return 'Male';
  if (lower === 'female') return 'Female';
  if (lower === 'unknown') return 'Unknown';
  return short;
}

function extractServicePersonName(person: Record<string, unknown>): string {
  const direct =
    readNonEmptyString(person['name']) ??
    readNonEmptyString(person['fullName']) ??
    readNonEmptyString(person['displayName']);
  if (direct) {
    return direct;
  }
  const details = readRecord(person['details']);
  const detailsName = details
    ? (readNonEmptyString(details['name']) ?? readNonEmptyString(details['fullName']))
    : null;
  if (detailsName) {
    return detailsName;
  }
  const nameConclusion = readRecord(person['nameConclusion']);
  const conclusionDetails = nameConclusion ? readRecord(nameConclusion['details']) : null;
  if (conclusionDetails) {
    for (const form of readRecordArray(conclusionDetails['nameForms'])) {
      const fullText = readNonEmptyString(form['fullText']);
      if (fullText) {
        return fullText;
      }
    }
  }
  return extractPersonName(person);
}

function extractServiceVital(
  container: Record<string, unknown>,
  field: 'birth' | 'death' | 'burial'
): { readonly date: string | null; readonly place: string | null } {
  const rawVital = readRecord(container[field]) ?? readRecord(container[`${field}Conclusion`]);
  const vitalDetails = (rawVital ? readRecord(rawVital['details']) : null) ?? rawVital;
  const date =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['date'], DATE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['dateText']))
      : null) ?? readNonEmptyString(container[`${field}Date`]);
  const place =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['place'], PLACE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['placeText']))
      : null) ?? readNonEmptyString(container[`${field}Place`]);
  return { date, place };
}

function extractServiceFacts(container: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  const rawFacts = [...readRecordArray(container['facts']), ...readRecordArray(container['otherFacts'])];
  for (const rawFact of rawFacts) {
    const details = readRecord(rawFact['details']) ?? rawFact;
    const rawType =
      readNonEmptyString(rawFact['type']) ?? readNonEmptyString(rawFact['conclusionType']) ?? 'Fact';
    const date = readFlexibleText(details['date'], DATE_TEXT_KEYS) ?? readNonEmptyString(details['dateText']);
    const place =
      readFlexibleText(details['place'], PLACE_TEXT_KEYS) ?? readNonEmptyString(details['placeText']);
    const value = readNonEmptyString(details['value']) ?? readNonEmptyString(details['description']);
    facts.push({ type: shortFactType(rawType), date, place, value });
  }
  return facts;
}

function addServiceRelatedPerson(
  map: Map<string, FsRelatedPerson>,
  raw: unknown,
  targetPid: string,
  relationship: 'parent' | 'spouse' | 'child'
): void {
  const rec = readRecord(raw);
  if (!rec) {
    return;
  }
  const relPid = (
    readNonEmptyString(rec['id']) ??
    readNonEmptyString(rec['personId']) ??
    extractResourceId(rec)
  )?.toUpperCase();
  if (!relPid || relPid === targetPid || map.has(relPid)) {
    return;
  }
  const extractedName = extractServicePersonName(rec);
  map.set(relPid, {
    pid: relPid,
    name: extractedName === '(unknown name)' ? null : extractedName,
    relationship,
  });
}

export function normalizeServicePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  if (root && readRecordArray(root['persons']).length > 0) {
    return normalizePersonResponse(root, pid, env, transport);
  }

  const data = (root ? readRecord(root['data']) : null) ?? root;
  const personNode = (data ? readRecord(data['person']) : null) ?? data;
  if (
    !data ||
    !personNode ||
    !(
      personNode['id'] ||
      personNode['personId'] ||
      personNode['name'] ||
      personNode['fullName'] ||
      personNode['nameConclusion'] ||
      personNode['details'] ||
      personNode['facts'] ||
      personNode['birth'] ||
      personNode['death'] ||
      personNode['burial']
    )
  ) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const details = readRecord(personNode['details']) ?? personNode;
  const targetPid = (
    readNonEmptyString(personNode['id']) ??
    readNonEmptyString(personNode['personId']) ??
    readNonEmptyString(data['id']) ??
    pid
  ).toUpperCase();
  const living =
    personNode['living'] === true || personNode['isLiving'] === true || details['living'] === true;
  const lifespan =
    readNonEmptyString(personNode['lifeSpan']) ??
    readNonEmptyString(personNode['lifespan']) ??
    readNonEmptyString(details['lifeSpan']) ??
    readNonEmptyString(details['lifespan']);

  const facts = extractServiceFacts(personNode);
  if (details !== personNode) {
    facts.push(...extractServiceFacts(details));
  }

  const birthVital = extractServiceVital(details, 'birth');
  const deathVital = extractServiceVital(details, 'death');
  const burialVital = extractServiceVital(details, 'burial');

  const vitalEntries: readonly {
    readonly type: 'Birth' | 'Death' | 'Burial';
    readonly vital: { readonly date: string | null; readonly place: string | null };
  }[] = [
    { type: 'Birth', vital: birthVital },
    { type: 'Death', vital: deathVital },
    { type: 'Burial', vital: burialVital },
  ];
  for (const entry of vitalEntries) {
    if (
      (entry.vital.date || entry.vital.place) &&
      !facts.some((fact) => fact.type.toLowerCase() === entry.type.toLowerCase())
    ) {
      facts.push({
        type: entry.type,
        date: entry.vital.date,
        place: entry.vital.place,
        value: null,
      });
    }
  }

  const birthFact = facts.find((f) => f.type.toLowerCase() === 'birth');
  const deathFact = facts.find((f) => f.type.toLowerCase() === 'death');
  const birth = {
    date: birthVital.date ?? birthFact?.date ?? null,
    place: birthVital.place ?? birthFact?.place ?? null,
  };
  const death = {
    date: deathVital.date ?? deathFact?.date ?? null,
    place: deathVital.place ?? deathFact?.place ?? null,
  };

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsRelatedPerson>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  for (const item of [...readRecordArray(data['parents']), ...readRecordArray(data['familiesAsChild'])]) {
    const coupleKeys = ['parent1', 'parent2', 'father', 'mother', 'husband', 'wife'] as const;
    const nestedParents = readRecordArray(item['parents']);
    let foundNested = false;
    for (const key of coupleKeys) {
      if (item[key]) {
        addServiceRelatedPerson(parentsMap, item[key], targetPid, 'parent');
        foundNested = true;
      }
    }
    for (const parent of nestedParents) {
      addServiceRelatedPerson(parentsMap, parent, targetPid, 'parent');
      foundNested = true;
    }
    if (!foundNested) {
      addServiceRelatedPerson(parentsMap, item, targetPid, 'parent');
    }
  }

  for (const item of [
    ...readRecordArray(data['spouses']),
    ...readRecordArray(data['familiesAsParent']),
    ...readRecordArray(data['families']),
  ]) {
    const partnerKeys = ['spouse', 'husband', 'wife', 'parent1', 'parent2'] as const;
    let foundPartner = false;
    for (const key of partnerKeys) {
      if (item[key]) {
        addServiceRelatedPerson(spousesMap, item[key], targetPid, 'spouse');
        foundPartner = true;
      }
    }
    if (!foundPartner) {
      addServiceRelatedPerson(spousesMap, item, targetPid, 'spouse');
    }
    for (const child of readRecordArray(item['children'])) {
      addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
    }
  }

  for (const child of readRecordArray(data['children'])) {
    addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
  }

  return {
    ok: true,
    pid: targetPid,
    name: extractServicePersonName(personNode),
    gender: normalizeGenderLabel(personNode['gender'] ?? details['gender']),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

export function normalizeServiceSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(root, pid, limit, env, transport);
  }
  if (data && readRecordArray(data['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(data, pid, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['sources'] ??
          data?.['sourceReferences'] ??
          data?.['source-references'] ??
          root?.['sources'] ??
          root?.['sourceReferences'] ??
          root?.['source-references'] ??
          root?.['data']
      );

  const items: FsSourceItem[] = [];
  for (const entry of rawItems) {
    const id =
      readNonEmptyString(entry['id']) ??
      readNonEmptyString(entry['sourceId']) ??
      readNonEmptyString(entry['descriptionId']) ??
      `src-${items.length + 1}`;
    const title =
      readLocalizedText(entry['title'] ?? entry['titles'] ?? entry['sourceTitle']) ?? '(untitled source)';
    const citation = readLocalizedText(entry['citation'] ?? entry['citations'] ?? entry['sourceCitation']);
    const rawUrl =
      readNonEmptyString(entry['url']) ??
      readNonEmptyString(entry['about']) ??
      readNonEmptyString(entry['uri']) ??
      readNonEmptyString(entry['webUrl']);
    const notes: string[] = [];
    if (Array.isArray(entry['notes'])) {
      for (const note of entry['notes']) {
        const direct = readNonEmptyString(note);
        if (direct) {
          notes.push(direct);
          continue;
        }
        const rec = readRecord(note);
        const text = rec ? readNonEmptyString(rec['text']) : null;
        if (text) {
          notes.push(text);
        }
      }
    } else {
      const singleNote = readNonEmptyString(entry['note']);
      if (singleNote) {
        notes.push(singleNote);
      }
    }
    const attribution = readRecord(entry['attribution']);
    const modifiedRaw = entry['modified'] ?? entry['modifiedDate'] ?? attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    items.push({
      id,
      title,
      citation,
      url: rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : null,
      notes,
      modified,
    });
  }

  return {
    ok: true,
    pid,
    total: items.length,
    sources: items.slice(0, limit),
    url: buildSourcesWebUrl(env, pid),
    transport,
  };
}

export function normalizeServiceAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  const rawCollection =
    data?.['persons'] ??
    data?.['ancestors'] ??
    data?.['ahnentafel'] ??
    root?.['persons'] ??
    root?.['ancestors'] ??
    root?.['ahnentafel'];

  const entries: Array<{ readonly person: Record<string, unknown>; readonly fallbackAsc: number | null }> =
    [];
  if (Array.isArray(rawCollection)) {
    for (const person of readRecordArray(rawCollection)) {
      entries.push({ person, fallbackAsc: null });
    }
  } else {
    const mapRecord = readRecord(rawCollection);
    if (mapRecord) {
      for (const [key, val] of Object.entries(mapRecord)) {
        const rec = readRecord(val);
        if (!rec) {
          continue;
        }
        const fallbackAsc = /^\d+$/.test(key) ? Number.parseInt(key, 10) : null;
        entries.push({ person: rec, fallbackAsc });
      }
    }
  }

  const ancestors: FsAncestryEntry[] = [];
  for (const { person, fallbackAsc } of entries) {
    const personPid = (
      readNonEmptyString(person['id']) ?? readNonEmptyString(person['personId'])
    )?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascRaw =
      person['ascendancyNumber'] ?? person['ahnentafel'] ?? display?.['ascendancyNumber'] ?? fallbackAsc;
    const ascNum =
      typeof ascRaw === 'number' && Number.isFinite(ascRaw)
        ? ascRaw
        : typeof ascRaw === 'string' && /^\d+$/.test(ascRaw.trim())
          ? Number.parseInt(ascRaw.trim(), 10)
          : null;
    const genRaw = person['generation'];
    const generation =
      typeof genRaw === 'number' && Number.isFinite(genRaw)
        ? genRaw
        : ascNum !== null && ascNum >= 1
          ? Math.floor(Math.log2(ascNum)) + 1
          : null;
    const facts = extractFacts(person);
    const serviceBirth = extractServiceVital(person, 'birth');
    const serviceDeath = extractServiceVital(person, 'death');
    const gedcomBirth = extractVital(person, facts, 'birth');
    const gedcomDeath = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractServicePersonName(person),
      living: person['living'] === true || person['isLiving'] === true,
      lifespan:
        readNonEmptyString(person['lifeSpan']) ??
        readNonEmptyString(person['lifespan']) ??
        (display ? readNonEmptyString(display['lifespan']) : null),
      birth_date: serviceBirth.date ?? gedcomBirth.date,
      birth_place: serviceBirth.place ?? gedcomBirth.place,
      death_date: serviceDeath.date ?? gedcomDeath.date,
      death_place: serviceDeath.place ?? gedcomDeath.place,
      url: buildPersonWebUrl(env, personPid),
    });
  }

  ancestors.sort((a, b) => (a.ascendancy_number ?? 999_999) - (b.ascendancy_number ?? 999_999));
  const containsLiving = ancestors.some((a) => a.living);

  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

export function normalizeServiceMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeMemoriesResponse(root, pid, filterType, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['memories'] ??
          data?.['artifacts'] ??
          data?.['items'] ??
          root?.['memories'] ??
          root?.['artifacts'] ??
          root?.['items'] ??
          root?.['data']
      );

  const allItems: FsMemoryItem[] = [];
  for (const item of rawItems) {
    const rawId = item['id'] ?? item['artifactId'] ?? item['memoryId'];
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : readNonEmptyString(rawId);
    if (!id) {
      continue;
    }
    const contentType =
      readNonEmptyString(item['contentType']) ??
      readNonEmptyString(item['mediaType']) ??
      readNonEmptyString(item['mimeType']);
    const resourceType =
      readNonEmptyString(item['category']) ??
      readNonEmptyString(item['artifactType']) ??
      readNonEmptyString(item['type']) ??
      readNonEmptyString(item['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(item['links']);
    const artifactLink = links ? readRecord(links['artifact']) : null;
    const memoryLink = links ? readRecord(links['memory']) : null;
    const rawArtifactUrl =
      readNonEmptyString(item['artifactUrl']) ??
      readNonEmptyString(item['originalUrl']) ??
      readNonEmptyString(item['url']) ??
      (artifactLink ? readNonEmptyString(artifactLink['href']) : null) ??
      readNonEmptyString(item['about']);
    const artifactUrl = rawArtifactUrl && /^https?:\/\//i.test(rawArtifactUrl) ? rawArtifactUrl : null;
    const pageUrl =
      readNonEmptyString(item['pageUrl']) ??
      readNonEmptyString(item['memoryUrl']) ??
      (memoryLink ? readNonEmptyString(memoryLink['href']) : null) ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(item['title'] ?? item['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      description: readLocalizedText(item['description'] ?? item['descriptions']),
    });
  }

  const filtered =
    filterType === 'all' ? allItems : allItems.filter((item) => item.media_type === filterType);

  return {
    ok: true,
    pid,
    filter_type: filterType,
    total: filtered.length,
    memories: filtered.slice(0, limit),
    url: buildMemoriesWebUrl(env, pid),
    transport,
  };
}
