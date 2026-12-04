import type React from 'react';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { WebMcpRegisteredToolDefinition } from '../../browser/webMcpAdapter.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUi } from '../../context/ArchiveUiContext.js';
import {
  checkWebMcpRateLimit,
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
  type WebMcpRateLimitState,
  WebMcpSearchInputSchema,
  WebMcpSlugInputSchema,
  WebMcpSourceReaderInputSchema,
  type WebMcpToolEnvelope,
  WebMcpYearInputSchema,
} from '../../lib/webMcpModel.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { useWebMcpState } from './WebMcpContext.js';

const STATIC_NAV_ROUTES = new Set(['/', '/places', '/tree', '/time', '/kinship', '/evidence']);

/**
 * Headless `appShell` bridge mounted inside `BrowserRouter` and strictly after `PrivateArchiveGate`.
 * Registers route-scoped WebMCP tools via `AbortController` and tears them down cleanly on route
 * change, pause, unmount, or session revocation.
 */
export const WebMcpShellBridge: React.FC = () => {
  const webMcp = useWebMcpState();
  const adapter = webMcp?.adapter;
  const supported = Boolean(webMcp?.supported);
  const paused = Boolean(webMcp?.paused);
  const setActiveTools = webMcp?.setActiveTools;
  const recordInvocation = webMcp?.recordInvocation;
  const { bundle, siteConfig, capabilities, readableSourceIds } = useArchiveData();
  const { setActiveYear, openSourceReader } = useArchiveUi();
  const { plugins } = useKinloomPlugins();
  const location = useLocation();
  const navigate = useNavigate();
  const rateLimitRef = useRef<WebMcpRateLimitState>({ timestamps: [] });

  useEffect(() => {
    if (!adapter || !supported || paused) {
      setActiveTools?.([]);
      return undefined;
    }
    if (!bundle || capabilities.canReadArchive === false) {
      setActiveTools?.([]);
      return undefined;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const routeInfo = resolveWebMcpRouteScope(location.pathname);
    const registeredNames: string[] = [];

    const wrapHandler = <T,>(
      toolName: string,
      fn: (input: unknown, execSignal?: AbortSignal) => Promise<WebMcpToolEnvelope<T>>
    ) => {
      return async (
        input: unknown,
        execCtx?: { readonly signal?: AbortSignal }
      ): Promise<WebMcpToolEnvelope<T>> => {
        if (signal.aborted || execCtx?.signal?.aborted) {
          return { ok: false, error: 'SESSION_EXPIRED', message: 'Tool session is no longer active.' };
        }
        const limitCheck = checkWebMcpRateLimit(rateLimitRef.current, Date.now());
        rateLimitRef.current = limitCheck.nextState;
        if (!limitCheck.allowed) {
          return {
            ok: false,
            error: 'RATE_LIMITED',
            message: 'Too many tool calls; wait briefly before retrying.',
            retryAfterMs: limitCheck.retryAfterMs,
          };
        }
        recordInvocation?.(toolName);
        try {
          return await fn(input, execCtx?.signal);
        } catch {
          return {
            ok: false,
            error: 'EXECUTION_FAILED',
            message: 'Unable to complete the requested archive action.',
          };
        }
      };
    };

    const tools: WebMcpRegisteredToolDefinition[] = [
      {
        name: 'kinloom_get_archive_overview',
        description:
          'Returns site title, counts of deceased people, places, and sources, plus the current route.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true },
        execute: wrapHandler('kinloom_get_archive_overview', async () => ({
          ok: true,
          data: {
            siteTitle: siteConfig.site.title,
            currentRoute: location.pathname,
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
            const slug = decodeURIComponent(target.slice('/person/'.length));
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
            const slug = decodeURIComponent(target.slice('/place/'.length));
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

    // Route-scoped contextual tools
    if (routeInfo.scope === 'person_detail' && routeInfo.slug) {
      const currentSlug = routeInfo.slug;
      tools.push({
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
      });
    } else if (routeInfo.scope === 'place_detail' && routeInfo.slug) {
      const currentSlug = routeInfo.slug;
      tools.push({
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
      });
    } else if (routeInfo.scope === 'tree') {
      tools.push({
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
      });
    } else if (routeInfo.scope === 'time') {
      tools.push({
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
      });
    } else if (routeInfo.scope === 'kinship') {
      tools.push({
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
      });
    } else if (routeInfo.scope === 'evidence') {
      tools.push({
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
      });
    }

    // Sibling UI plugin declarative WebMCP contributions (enforced deceased_only + readOnly)
    const siblingEntries = plugins.flatMap((plugin) =>
      (plugin.webMcpTools ?? []).map((tool) => ({ pluginId: plugin.id, tool }))
    );
    const activeSiblingTools = resolveActiveSiblingWebMcpTools(siblingEntries, location.pathname);
    for (const sibling of activeSiblingTools) {
      tools.push({
        name: sibling.namespacedName,
        description: sibling.contribution.description,
        inputSchema: { type: 'object', additionalProperties: true },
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
            pathname: location.pathname,
            ...(execSignal ? { signal: execSignal } : {}),
          });
          return { ok: true, data: result };
        }),
      });
    }

    const registrationBatch = Promise.resolve().then(() => {
      for (const def of tools) {
        if (signal.aborted) break;
        if (adapter.registerTool(def, signal)) {
          registeredNames.push(def.name);
        }
      }
      if (!signal.aborted) {
        setActiveTools?.(registeredNames);
      }
    });
    adapter.waitForToolsUntil(registrationBatch);

    return () => {
      controller.abort();
    };
  }, [
    adapter,
    supported,
    paused,
    setActiveTools,
    recordInvocation,
    bundle,
    siteConfig.site.title,
    capabilities.canReadArchive,
    readableSourceIds,
    location.pathname,
    navigate,
    setActiveYear,
    openSourceReader,
    plugins,
  ]);

  return null;
};
