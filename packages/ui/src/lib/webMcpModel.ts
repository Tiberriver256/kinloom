import {
  type ArchiveBundle,
  findKinshipPath,
  type KinloomWebMcpToolContribution,
  namespaceAgentToolName,
  type Person,
  type Place,
} from '@kinloom/core';
import { z } from 'zod';

export const WEBMCP_MAX_TEXT_BYTES = 8 * 1024;
export const WEBMCP_RATE_LIMIT_MAX_CALLS = 30;
export const WEBMCP_RATE_LIMIT_WINDOW_MS = 10_000;

export interface WebMcpToolSuccess<T> {
  readonly ok: true;
  readonly data: T;
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface WebMcpToolFailure {
  readonly ok: false;
  readonly error:
    | 'INVALID_INPUT'
    | 'NOT_FOUND_OR_REDACTED'
    | 'RATE_LIMITED'
    | 'SESSION_EXPIRED'
    | 'UNAVAILABLE'
    | 'EXECUTION_FAILED';
  readonly message: string;
  readonly retryAfterMs?: number;
}

export type WebMcpToolEnvelope<T = unknown> = WebMcpToolSuccess<T> | WebMcpToolFailure;

/**
 * Strict v1 living-person privacy wall for browser-side WebMCP tools.
 * Refuses any living person or redacted `'Living'` placeholder regardless of logged-in role.
 */
export function isDeceasedPublicPersonForWebMcp(person: Person | null | undefined): person is Person {
  if (!person) {
    return false;
  }
  return !person.is_living && person.full_name.trim() !== 'Living';
}

export interface WebMcpTruncatedText {
  readonly text: string;
  readonly truncated: boolean;
  readonly contentTrust: 'untrusted_archival_text';
}

/**
 * Truncates untrusted archival prose (biographies, notes, transcriptions) to a safe UTF-8 byte cap.
 */
export function truncateUntrustedArchivalText(
  raw: string,
  maxBytes: number = WEBMCP_MAX_TEXT_BYTES
): WebMcpTruncatedText {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(raw);
  if (encoded.byteLength <= maxBytes) {
    return { text: raw, truncated: false, contentTrust: 'untrusted_archival_text' };
  }
  let end = Math.min(raw.length, maxBytes);
  while (end > 0 && encoder.encode(raw.slice(0, end)).byteLength > maxBytes) {
    end -= Math.max(1, Math.floor((encoder.encode(raw.slice(0, end)).byteLength - maxBytes) / 2));
  }
  return {
    text: `${raw.slice(0, Math.max(0, end)).trimEnd()}…`,
    truncated: true,
    contentTrust: 'untrusted_archival_text',
  };
}

export interface WebMcpPersonSummary {
  readonly slug: string;
  readonly fullName: string;
  readonly birthYear: number | null;
  readonly deathYear: number | null;
  readonly branch: string | null;
}

export interface WebMcpPersonDossier {
  readonly slug: string;
  readonly fullName: string;
  readonly birthDate: string | null;
  readonly deathDate: string | null;
  readonly birthYear: number | null;
  readonly deathYear: number | null;
  readonly deceasedRelatives: readonly { readonly slug: string; readonly fullName: string }[];
  readonly linkedPlaces: readonly string[];
}

export function projectDeceasedPersonSummaryForWebMcp(person: Person): WebMcpPersonSummary | null {
  if (!isDeceasedPublicPersonForWebMcp(person)) {
    return null;
  }
  return {
    slug: person.slug,
    fullName: person.full_name,
    birthYear: person.birth_year,
    deathYear: person.death_year,
    branch: person.branch ?? null,
  };
}

export function projectDeceasedPersonForWebMcp(
  person: Person | null | undefined,
  bundle: ArchiveBundle
): WebMcpPersonDossier | null {
  if (!isDeceasedPublicPersonForWebMcp(person)) {
    return null;
  }
  const peopleById = new Map<string, Person>(bundle.people.map((p) => [p.id, p]));
  const placesById = new Map<string, Place>(bundle.places.map((p) => [p.id, p]));
  const relatedIds = new Set<string>();
  for (const edge of bundle.kinship) {
    if (edge.from === person.id) {
      relatedIds.add(edge.to);
    } else if (edge.to === person.id) {
      relatedIds.add(edge.from);
    }
  }
  const deceasedRelatives: { slug: string; fullName: string }[] = [];
  for (const relId of relatedIds) {
    const rel = peopleById.get(relId);
    if (isDeceasedPublicPersonForWebMcp(rel)) {
      deceasedRelatives.push({ slug: rel.slug, fullName: rel.full_name });
    }
  }
  deceasedRelatives.sort((a, b) => a.fullName.localeCompare(b.fullName));

  const linkedPlaceSlugs = new Set<string>();
  if (person.primary_place_id) {
    const pp = placesById.get(person.primary_place_id);
    if (pp) linkedPlaceSlugs.add(pp.slug);
  }
  for (const ev of bundle.events) {
    if (ev.place_id && ev.participants.some((part) => part.person_id === person.id)) {
      const pl = placesById.get(ev.place_id);
      if (pl) linkedPlaceSlugs.add(pl.slug);
    }
  }

  return {
    slug: person.slug,
    fullName: person.full_name,
    birthDate: person.birth_edtf || null,
    deathDate: person.death_edtf || null,
    birthYear: person.birth_year,
    deathYear: person.death_year,
    deceasedRelatives,
    linkedPlaces: [...linkedPlaceSlugs].sort(),
  };
}

export function searchDeceasedPeopleForWebMcp(
  bundle: ArchiveBundle,
  query: string,
  limit = 10
): readonly WebMcpPersonSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }
  const clampedLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  const results: WebMcpPersonSummary[] = [];
  for (const person of bundle.people) {
    if (!isDeceasedPublicPersonForWebMcp(person)) {
      continue;
    }
    const haystack = `${person.full_name} ${person.alt_names.join(' ')} ${person.slug}`.toLowerCase();
    if (haystack.includes(needle)) {
      const summary = projectDeceasedPersonSummaryForWebMcp(person);
      if (summary) {
        results.push(summary);
      }
      if (results.length >= clampedLimit) {
        break;
      }
    }
  }
  return results;
}

export function searchPlacesForWebMcp(
  bundle: ArchiveBundle,
  query: string,
  limit = 10
): readonly { readonly slug: string; readonly name: string; readonly placeType: string }[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }
  const clampedLimit = Math.max(1, Math.min(25, Math.floor(limit)));
  return bundle.places
    .filter((place) => {
      const hay = `${place.name} ${place.full_name} ${place.slug} ${place.summary ?? ''}`.toLowerCase();
      return hay.includes(needle);
    })
    .slice(0, clampedLimit)
    .map((place) => ({
      slug: place.slug,
      name: place.name,
      placeType: place.place_type,
    }));
}

export function computeDeceasedKinshipForWebMcp(
  bundle: ArchiveBundle,
  fromSlug: string,
  toSlug: string
): { readonly label: string; readonly path: readonly { slug: string; fullName: string }[] } | null {
  const from = bundle.people.find((p) => p.slug === fromSlug || p.id === fromSlug);
  const to = bundle.people.find((p) => p.slug === toSlug || p.id === toSlug);
  if (!isDeceasedPublicPersonForWebMcp(from) || !isDeceasedPublicPersonForWebMcp(to)) {
    return null;
  }
  const placesById = new Map<string, Place>(bundle.places.map((p) => [p.id, p]));
  const result = findKinshipPath({ fromId: from.id, toId: to.id, bundle, placesById });
  if (!result.connected) {
    return null;
  }
  const peopleById = new Map<string, Person>(bundle.people.map((p) => [p.id, p]));
  const safePath: { slug: string; fullName: string }[] = [];
  for (const stepId of result.personIds) {
    const stepPerson = peopleById.get(stepId);
    if (!isDeceasedPublicPersonForWebMcp(stepPerson)) {
      return null;
    }
    safePath.push({ slug: stepPerson.slug, fullName: stepPerson.full_name });
  }
  return {
    label: result.relationshipLabel,
    path: safePath,
  };
}

export interface WebMcpRateLimitState {
  readonly timestamps: readonly number[];
}

export function checkWebMcpRateLimit(
  state: WebMcpRateLimitState,
  nowMs: number,
  maxCalls: number = WEBMCP_RATE_LIMIT_MAX_CALLS,
  windowMs: number = WEBMCP_RATE_LIMIT_WINDOW_MS
): { readonly allowed: boolean; readonly nextState: WebMcpRateLimitState; readonly retryAfterMs: number } {
  const cutoff = nowMs - windowMs;
  const active = state.timestamps.filter((t) => t > cutoff);
  if (active.length >= maxCalls) {
    const oldest = active[0] ?? nowMs;
    return {
      allowed: false,
      nextState: { timestamps: active },
      retryAfterMs: Math.max(100, oldest + windowMs - nowMs),
    };
  }
  return {
    allowed: true,
    nextState: { timestamps: [...active, nowMs] },
    retryAfterMs: 0,
  };
}

export type WebMcpRouteScope =
  | 'global'
  | 'person_detail'
  | 'place_detail'
  | 'tree'
  | 'time'
  | 'kinship'
  | 'evidence';

export function resolveWebMcpRouteScope(pathname: string): {
  readonly scope: WebMcpRouteScope;
  readonly slug?: string;
} {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean.startsWith('/person/')) {
    try {
      const slug = decodeURIComponent(clean.slice('/person/'.length));
      return slug ? { scope: 'person_detail', slug } : { scope: 'global' };
    } catch {
      return { scope: 'global' };
    }
  }
  if (clean.startsWith('/place/')) {
    try {
      const slug = decodeURIComponent(clean.slice('/place/'.length));
      return slug ? { scope: 'place_detail', slug } : { scope: 'global' };
    } catch {
      return { scope: 'global' };
    }
  }
  if (clean === '/tree') return { scope: 'tree' };
  if (clean === '/time') return { scope: 'time' };
  if (clean === '/kinship') return { scope: 'kinship' };
  if (clean === '/evidence') return { scope: 'evidence' };
  return { scope: 'global' };
}

export interface CompiledWebMcpSiblingTool {
  readonly namespacedName: string;
  readonly pluginId: string;
  readonly contribution: KinloomWebMcpToolContribution;
}

export function resolveActiveSiblingWebMcpTools(
  contributions: readonly { readonly pluginId: string; readonly tool: KinloomWebMcpToolContribution }[],
  pathname: string
): readonly CompiledWebMcpSiblingTool[] {
  const clean = pathname.replace(/\/+$/, '') || '/';
  const out: CompiledWebMcpSiblingTool[] = [];
  for (const entry of contributions) {
    if (entry.tool.privacy !== 'deceased_only' || !entry.tool.readOnly) {
      continue;
    }
    if (entry.tool.routePrefix) {
      const prefix = entry.tool.routePrefix.replace(/\/+$/, '') || '/';
      if (clean !== prefix && !clean.startsWith(`${prefix}/`)) {
        continue;
      }
    }
    out.push({
      namespacedName: namespaceAgentToolName(entry.pluginId, entry.tool.name),
      pluginId: entry.pluginId,
      contribution: entry.tool,
    });
  }
  return out.sort((a, b) => a.namespacedName.localeCompare(b.namespacedName));
}

export const WebMcpSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(25).optional(),
});

export const WebMcpSlugInputSchema = z.object({
  slug: z.string().trim().min(1).max(160),
});

export const WebMcpNavigateInputSchema = z.object({
  route: z.string().trim().min(1).max(200),
});

export const WebMcpYearInputSchema = z.object({
  year: z.number().int().min(1000).max(2100),
});

export const WebMcpKinshipInputSchema = z.object({
  fromSlug: z.string().trim().min(1).max(160),
  toSlug: z.string().trim().min(1).max(160),
});

export const WebMcpSourceReaderInputSchema = z.object({
  sourceId: z.string().trim().min(1).max(160),
});
