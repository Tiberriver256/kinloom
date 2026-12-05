import type { ArchiveBundle } from '@kinloom/core';
import { z } from 'zod';
import type { WebMcpRegisteredToolDefinition } from '../../browser/webMcpAdapter.js';
import {
  computeDeceasedKinshipForWebMcp,
  isDeceasedPublicPersonForWebMcp,
  projectDeceasedPersonForWebMcp,
  resolveActiveSiblingWebMcpTools,
  resolveWebMcpRouteScope,
  searchDeceasedPeopleForWebMcp,
  searchPlacesForWebMcp,
  truncateUntrustedArchivalText,
  WebMcpKinshipInputSchema,
  WebMcpNavigateInputSchema,
  WebMcpSearchInputSchema,
  WebMcpSlugInputSchema,
  WebMcpSourceReaderInputSchema,
  type WebMcpToolEnvelope,
  WebMcpYearInputSchema,
} from '../../lib/webMcpModel.js';
import type { KinloomUiPlugin } from '../types.js';

const STATIC_NAV_ROUTES = new Set(['/', '/places', '/tree', '/time', '/kinship', '/evidence']);
const FALLBACK_OBJECT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: true,
};

export type WebMcpToolHandlerWrapper = <T>(
  toolName: string,
  fn: (input: unknown, execSignal?: AbortSignal) => Promise<WebMcpToolEnvelope<T>>
) => (input: unknown, execCtx?: { readonly signal?: AbortSignal }) => Promise<WebMcpToolEnvelope<T>>;

export interface BuildWebMcpToolsParams {
  readonly bundle: ArchiveBundle;
  readonly siteTitle: string;
  readonly pathname: string;
  readonly readableSourceIds: ReadonlySet<string>;
  readonly plugins: readonly KinloomUiPlugin[];
  readonly navigate: (to: string) => void;
  readonly setActiveYear: (year: number) => void;
  readonly openSourceReader: (params: { readonly sourceId: string }) => void;
  readonly wrapHandler: WebMcpToolHandlerWrapper;
}

export function safeDecodeUriComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function zodSchemaToWebMcpInputSchema(schema: z.ZodType): Readonly<Record<string, unknown>> {
  try {
    const jsonSchema = z.toJSONSchema(schema);
    if (jsonSchema && typeof jsonSchema === 'object' && !Array.isArray(jsonSchema)) {
      return jsonSchema as Readonly<Record<string, unknown>>;
    }
    return FALLBACK_OBJECT_SCHEMA;
  } catch {
    return FALLBACK_OBJECT_SCHEMA;
  }
}

function buildGlobalTools(params: BuildWebMcpToolsParams): WebMcpRegisteredToolDefinition[] {
  const { bundle, siteTitle, pathname, navigate, wrapHandler } = params;

  return [
    {
      name: 'kinloom_get_archive_overview',
      description:
        'Returns site title, counts of deceased people, places, and sources, plus the current route.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      execute: wrapHandler('kinloom_get_archive_overview', async () => ({
        ok: true,
        data: {
          siteTitle,
          currentRoute: pathname,
          deceasedPeopleCount: bundle.people.filter(isDeceasedPublicPersonForWebMcp).length,
          placesCount: bundle.places.length,
          sourcesCount: bundle.sources.length,
        },
      })),
    },
    {
      name: 'kinloom_search_people',
      description: 'Searches strictly deceased people in the family archive by name or summary.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Name or keyword to search' },
          limit: { type: 'integer', minimum: 1, maximum: 25 },
        },
        required: ['query'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      execute: wrapHandler('kinloom_search_people', async (raw) => {
        const parsed = WebMcpSearchInputSchema.safeParse(raw);
        if (!parsed.success) {
          return { ok: false, error: 'INVALID_INPUT', message: 'Invalid search query.' };
        }
        return {
          ok: true,
          data: searchDeceasedPeopleForWebMcp(bundle, parsed.data.query, parsed.data.limit ?? 10),
        };
      }),
    },
    {
      name: 'kinloom_get_person',
      description:
        'Returns a deceased person dossier (vital dates, deceased relatives, places, and truncated biography). Refuses living people.',
      inputSchema: {
        type: 'object',
        properties: { slug: { type: 'string', description: 'Person URL slug' } },
        required: ['slug'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: wrapHandler('kinloom_get_person', async (raw) => {
        const parsed = WebMcpSlugInputSchema.safeParse(raw);
        if (!parsed.success) {
          return { ok: false, error: 'INVALID_INPUT', message: 'A valid person slug is required.' };
        }
        const match = bundle.people.find((p) => p.slug === parsed.data.slug || p.id === parsed.data.slug);
        const dossier = projectDeceasedPersonForWebMcp(match, bundle);
        if (!dossier) {
          return {
            ok: false,
            error: 'NOT_FOUND_OR_REDACTED',
            message: 'Person not found or is living/redacted.',
          };
        }
        return { ok: true, data: dossier };
      }),
    },
    {
      name: 'kinloom_search_places',
      description: 'Searches historical places in the archive by name or summary.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 25 },
        },
        required: ['query'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      execute: wrapHandler('kinloom_search_places', async (raw) => {
        const parsed = WebMcpSearchInputSchema.safeParse(raw);
        if (!parsed.success) {
          return { ok: false, error: 'INVALID_INPUT', message: 'Invalid place search query.' };
        }
        return {
          ok: true,
          data: searchPlacesForWebMcp(bundle, parsed.data.query, parsed.data.limit ?? 10),
        };
      }),
    },
    {
      name: 'kinloom_navigate',
      description:
        'Navigates the active archive tab to a validated public route or deceased person/place page.',
      inputSchema: {
        type: 'object',
        properties: {
          route: {
            type: 'string',
            description:
              'One of /, /places, /tree, /time, /kinship, /evidence, /person/:slug, or /place/:slug',
          },
        },
        required: ['route'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      execute: wrapHandler('kinloom_navigate', async (raw) => {
        const parsed = WebMcpNavigateInputSchema.safeParse(raw);
        if (!parsed.success) {
          return { ok: false, error: 'INVALID_INPUT', message: 'A route path is required.' };
        }
        const target = parsed.data.route.replace(/\/+$/, '') || '/';
        if (STATIC_NAV_ROUTES.has(target)) {
          navigate(target);
          return { ok: true, data: { navigatedTo: target } };
        }
        if (target.startsWith('/person/')) {
          const slug = safeDecodeUriComponent(target.slice('/person/'.length));
          if (slug === null) {
            return { ok: false, error: 'INVALID_INPUT', message: 'Invalid URL encoding in person route.' };
          }
          const person = bundle.people.find((p) => p.slug === slug);
          if (!isDeceasedPublicPersonForWebMcp(person)) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'Target person does not exist or is living.',
            };
          }
          navigate(`/person/${encodeURIComponent(person.slug)}`);
          return { ok: true, data: { navigatedTo: `/person/${person.slug}` } };
        }
        if (target.startsWith('/place/')) {
          const slug = safeDecodeUriComponent(target.slice('/place/'.length));
          if (slug === null) {
            return { ok: false, error: 'INVALID_INPUT', message: 'Invalid URL encoding in place route.' };
          }
          const place = bundle.places.find((p) => p.slug === slug);
          if (!place) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'Target place was not found.',
            };
          }
          navigate(`/place/${encodeURIComponent(place.slug)}`);
          return { ok: true, data: { navigatedTo: `/place/${place.slug}` } };
        }
        return { ok: false, error: 'INVALID_INPUT', message: 'Unsupported navigation route.' };
      }),
    },
  ];
}

function buildRouteScopedTools(params: BuildWebMcpToolsParams): WebMcpRegisteredToolDefinition[] {
  const { bundle, pathname, readableSourceIds, navigate, setActiveYear, openSourceReader, wrapHandler } =
    params;
  const routeInfo = resolveWebMcpRouteScope(pathname);

  if (routeInfo.scope === 'person_detail' && routeInfo.slug) {
    const currentSlug = routeInfo.slug;
    return [
      {
        name: 'kinloom_get_current_person_sources',
        description: 'Lists source citations linked to the currently viewed deceased person.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        execute: wrapHandler('kinloom_get_current_person_sources', async () => {
          const person = bundle.people.find((p) => p.slug === currentSlug);
          if (!isDeceasedPublicPersonForWebMcp(person)) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'Current person is unavailable or living.',
            };
          }
          const linkedEventSourceIds = new Set<string>();
          for (const ev of bundle.events) {
            if (ev.participants.some((part) => part.person_id === person.id)) {
              for (const srcRef of ev.sources) {
                linkedEventSourceIds.add(srcRef.source_id);
              }
            }
          }
          const sources = bundle.sources
            .filter((s) => linkedEventSourceIds.has(s.id))
            .map((s) => ({
              id: s.id,
              sourceType: s.source_type,
              citation: truncateUntrustedArchivalText(s.citation, 512),
              readable: readableSourceIds.has(s.id),
            }));
          return { ok: true, data: { personSlug: person.slug, sources } };
        }),
      },
    ];
  }

  if (routeInfo.scope === 'place_detail' && routeInfo.slug) {
    const currentSlug = routeInfo.slug;
    return [
      {
        name: 'kinloom_get_current_place_people',
        description: 'Lists deceased people linked to the currently viewed place.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: wrapHandler('kinloom_get_current_place_people', async () => {
          const place = bundle.places.find((p) => p.slug === currentSlug);
          if (!place) {
            return { ok: false, error: 'NOT_FOUND_OR_REDACTED', message: 'Place not found.' };
          }
          const personIds = new Set<string>();
          for (const ev of bundle.events) {
            if (ev.place_id === place.id) {
              for (const part of ev.participants) personIds.add(part.person_id);
            }
          }
          const people = bundle.people
            .filter((p) => personIds.has(p.id) && isDeceasedPublicPersonForWebMcp(p))
            .map((p) => ({ slug: p.slug, fullName: p.full_name }));
          return { ok: true, data: { placeSlug: place.slug, people } };
        }),
      },
    ];
  }

  if (routeInfo.scope === 'tree') {
    return [
      {
        name: 'kinloom_focus_tree_person',
        description: 'Focuses the family tree view on a validated deceased person slug.',
        inputSchema: {
          type: 'object',
          properties: { slug: { type: 'string' } },
          required: ['slug'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false },
        execute: wrapHandler('kinloom_focus_tree_person', async (raw) => {
          const parsed = WebMcpSlugInputSchema.safeParse(raw);
          if (!parsed.success) {
            return { ok: false, error: 'INVALID_INPUT', message: 'Person slug is required.' };
          }
          const person = bundle.people.find((p) => p.slug === parsed.data.slug);
          if (!isDeceasedPublicPersonForWebMcp(person)) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'Person not found or living.',
            };
          }
          navigate(`/tree?focus=${encodeURIComponent(person.slug)}`);
          return { ok: true, data: { focusedSlug: person.slug } };
        }),
      },
    ];
  }

  if (routeInfo.scope === 'time') {
    return [
      {
        name: 'kinloom_filter_timeline_year',
        description: 'Jumps the archive timeline view to a specific historical year.',
        inputSchema: {
          type: 'object',
          properties: { year: { type: 'integer', minimum: 1000, maximum: 2100 } },
          required: ['year'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false },
        execute: wrapHandler('kinloom_filter_timeline_year', async (raw) => {
          const parsed = WebMcpYearInputSchema.safeParse(raw);
          if (!parsed.success) {
            return { ok: false, error: 'INVALID_INPUT', message: 'Provide a valid year (1000-2100).' };
          }
          setActiveYear(parsed.data.year);
          return { ok: true, data: { activeYear: parsed.data.year } };
        }),
      },
    ];
  }

  if (routeInfo.scope === 'kinship') {
    return [
      {
        name: 'kinloom_compute_kinship',
        description: 'Computes the genealogical relationship path between two deceased people.',
        inputSchema: {
          type: 'object',
          properties: {
            fromSlug: { type: 'string' },
            toSlug: { type: 'string' },
          },
          required: ['fromSlug', 'toSlug'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: wrapHandler('kinloom_compute_kinship', async (raw) => {
          const parsed = WebMcpKinshipInputSchema.safeParse(raw);
          if (!parsed.success) {
            return { ok: false, error: 'INVALID_INPUT', message: 'Provide fromSlug and toSlug.' };
          }
          const kinship = computeDeceasedKinshipForWebMcp(bundle, parsed.data.fromSlug, parsed.data.toSlug);
          if (!kinship) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'No deceased kinship path found.',
            };
          }
          return { ok: true, data: kinship };
        }),
      },
    ];
  }

  if (routeInfo.scope === 'evidence') {
    return [
      {
        name: 'kinloom_open_source_reader',
        description: 'Opens the primary source reader drawer for a verified readable source ID.',
        inputSchema: {
          type: 'object',
          properties: { sourceId: { type: 'string' } },
          required: ['sourceId'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false, untrustedContentHint: true },
        execute: wrapHandler('kinloom_open_source_reader', async (raw) => {
          const parsed = WebMcpSourceReaderInputSchema.safeParse(raw);
          if (!parsed.success) {
            return { ok: false, error: 'INVALID_INPUT', message: 'sourceId is required.' };
          }
          if (!readableSourceIds.has(parsed.data.sourceId)) {
            return {
              ok: false,
              error: 'NOT_FOUND_OR_REDACTED',
              message: 'Source is not available for reading.',
            };
          }
          openSourceReader({ sourceId: parsed.data.sourceId });
          return { ok: true, data: { openedSourceId: parsed.data.sourceId } };
        }),
      },
    ];
  }

  return [];
}

function buildSiblingPluginTools(params: BuildWebMcpToolsParams): WebMcpRegisteredToolDefinition[] {
  const { bundle, pathname, plugins, wrapHandler } = params;
  const siblingEntries = plugins.flatMap((plugin) =>
    (plugin.webMcpTools ?? []).map((tool) => ({ pluginId: plugin.id, tool }))
  );
  const activeSiblingTools = resolveActiveSiblingWebMcpTools(siblingEntries, pathname);

  return activeSiblingTools.map((sibling) => ({
    name: sibling.namespacedName,
    description: sibling.contribution.description,
    inputSchema: zodSchemaToWebMcpInputSchema(sibling.contribution.inputSchema),
    annotations: {
      readOnlyHint: true,
      ...(sibling.contribution.untrustedContent ? { untrustedContentHint: true } : {}),
    },
    execute: wrapHandler(sibling.namespacedName, async (raw, execSignal) => {
      const parsed = sibling.contribution.inputSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, error: 'INVALID_INPUT', message: 'Invalid tool arguments.' };
      }
      const result = await sibling.contribution.execute(parsed.data, {
        bundle,
        pathname,
        ...(execSignal ? { signal: execSignal } : {}),
      });
      return { ok: true, data: result };
    }),
  }));
}

export function buildWebMcpTools(params: BuildWebMcpToolsParams): readonly WebMcpRegisteredToolDefinition[] {
  return [...buildGlobalTools(params), ...buildRouteScopedTools(params), ...buildSiblingPluginTools(params)];
}
