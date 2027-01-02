import {
  AuthorTypeSchema,
  asBatchId,
  asRevisionId,
  BatchSubmissionSchema,
  ChangeKindSchema,
  EntityDeleteInputSchema,
  EntityRestoreInputSchema,
  EntityUpdateInputSchema,
  EntityWriteInputSchema,
  type KinloomSiteConfig,
  type RevisionQuery,
  StewardReviewInputSchema,
} from '@kinloom/core';
import { z } from 'zod';
import type { BundleReadService } from '../../services/bundleReadService.js';
import { tryFastValidateBatchSubmission } from '../../services/wikiWrite/batchCompiler.js';
import { KINLOOM_CHANGESET_VERSION_HEADER } from '../../services/wikiWrite/changesetPolicy.js';
import type { WikiWriteService } from '../../services/wikiWriteService.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { enforceCsrfOrigin, principalToRevisionAuthor, requireMinRole } from '../authMiddleware.js';
import {
  decodeSegment,
  type HttpRouteHandler,
  jsonResponse,
  parseEntityTypeParam,
  parsePositiveInt,
  readJsonBody,
} from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';

const OptionalSummaryBodySchema = z.object({
  summary: z.string().trim().min(3).optional(),
});

export interface WikiRouteHandlerDeps {
  readonly bundleReadService: BundleReadService;
  readonly wikiWriteService: WikiWriteService;
  readonly siteConfig: KinloomSiteConfig;
  readonly enabledServerPluginIds?: readonly string[];
  readonly serverVersion?: string;
  readonly mode?: 'private' | 'public';
}

function buildExportHeaders(etag: string, headRevisionId: number): Record<string, string> {
  return {
    etag,
    'x-kinloom-head-revision': String(headRevisionId),
    'cache-control': 'private, no-cache',
  };
}

/**
 * Produces a privacy-safe shell `KinloomSiteConfig` for unauthenticated visitors on a
 * private archive's sign-in gate — preserving title, description, theme, and brand while
 * stripping branches, surnames, featured kinship pairs, pronunciations, and extensions.
 */
export function buildUnauthenticatedPrivateShellConfig(siteConfig: KinloomSiteConfig): KinloomSiteConfig {
  return {
    schemaVersion: 1,
    site: siteConfig.site,
    ...(siteConfig.theme !== undefined ? { theme: siteConfig.theme } : {}),
    ...(siteConfig.brand !== undefined ? { brand: siteConfig.brand } : {}),
    branches: [],
    lineageSections: [],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: siteConfig.mapDefaults,
    privacy: siteConfig.privacy,
    ...(siteConfig.wiki !== undefined ? { wiki: siteConfig.wiki } : {}),
    ...(siteConfig.plugins !== undefined ? { plugins: siteConfig.plugins } : {}),
  };
}

export function createWikiRouteHandler(deps: WikiRouteHandlerDeps): HttpRouteHandler {
  const {
    bundleReadService,
    wikiWriteService,
    siteConfig,
    enabledServerPluginIds = [],
    serverVersion = KINLOOM_SERVER_VERSION,
    mode = 'private',
  } = deps;

  return async (ctx) => {
    const { request, url, pathname, method, segments, auth, telemetry } = ctx;

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/health') {
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        });
      }
      return jsonResponse(
        {
          ok: true,
          status: 'ok',
          version: serverVersion,
        },
        200,
        { 'cache-control': 'no-store' }
      );
    }

    if (method === 'GET' && pathname === '/api/site-config') {
      const isAuthenticated = auth.principal.kind !== 'anonymous';
      const exposedConfig =
        mode === 'public' || isAuthenticated
          ? siteConfig
          : buildUnauthenticatedPrivateShellConfig(siteConfig);
      const cacheControl = mode === 'public' ? 'no-cache' : 'private, no-store';
      return jsonResponse(
        {
          siteConfig: exposedConfig,
          mode,
          authenticated: isAuthenticated,
          enabledServerPlugins: [...enabledServerPluginIds],
        },
        200,
        {
          'cache-control': cacheControl,
          vary: 'Cookie, Authorization',
        }
      );
    }

    if (method === 'GET' && pathname === '/api/bundle') {
      if (mode !== 'public') {
        requireMinRole(auth.principal, 'viewer', {
          allowAgentScopes: ['write_batch', 'read_backup'],
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
      }
      const result = await timeSpan(telemetry, 'bundle', () =>
        bundleReadService.getBundle({
          ifNoneMatch: request.headers.get('if-none-match'),
          telemetry,
        })
      );
      const bundleCacheControl = mode === 'public' ? 'no-cache' : 'private, no-cache';
      if (result.status === 'not_modified') {
        return new Response(null, {
          status: 304,
          headers: {
            etag: result.etag,
            'cache-control': bundleCacheControl,
            vary: 'Cookie, Authorization',
          },
        });
      }
      return new Response(result.object.body, {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          ...(result.object.byteLength > 0 ? { 'content-length': String(result.object.byteLength) } : {}),
          etag: result.object.etag,
          'cache-control': bundleCacheControl,
          vary: 'Cookie, Authorization',
        },
      });
    }

    if (segments[0] === 'api' && segments[1] === 'entities') {
      if (method === 'POST' && segments.length === 3) {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const entityType = parseEntityTypeParam(decodeSegment(segments[2]));
        const body = EntityWriteInputSchema.parse(await readJsonBody(request));
        const created = await timeSpan(telemetry, 'd1', () =>
          wikiWriteService.createEntity({
            entityType,
            entityId: body.entity_id,
            data: body.data,
            summary: body.summary,
            hasPrimarySource: body.has_primary_source,
            changeKind: body.change_kind,
            includeInDigest: body.include_in_digest,
            author: principalToRevisionAuthor(auth.principal),
          })
        );
        telemetry?.setBundleRevision(created.revision.revision_id);
        return jsonResponse(created, 201);
      }

      if (segments.length === 4) {
        const entityType = parseEntityTypeParam(decodeSegment(segments[2]));
        const entityId = decodeSegment(segments[3]);

        if (method === 'GET') {
          requireMinRole(auth.principal, 'viewer', {
            allowAgentScopes: ['write_batch'],
            telemetry,
            bearerRejected: auth.bearerRejected,
          });
          const entity = await timeSpan(telemetry, 'd1', () =>
            bundleReadService.getEntity({ entityType, entityId })
          );
          return jsonResponse(entity, 200, { 'cache-control': 'private, no-store' });
        }

        if (method === 'PUT') {
          enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
          requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
          const body = EntityUpdateInputSchema.parse(await readJsonBody(request));
          const updated = await timeSpan(telemetry, 'd1', () =>
            wikiWriteService.updateEntity({
              entityType,
              entityId,
              expectedParentRevisionId: asRevisionId(body.expected_parent_revision_id),
              data: body.data,
              merge: body.merge,
              summary: body.summary,
              hasPrimarySource: body.has_primary_source,
              changeKind: body.change_kind,
              includeInDigest: body.include_in_digest,
              author: principalToRevisionAuthor(auth.principal),
            })
          );
          telemetry?.setBundleRevision(updated.revision.revision_id);
          return jsonResponse(updated, 200);
        }

        if (method === 'DELETE') {
          enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
          requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
          const body = EntityDeleteInputSchema.parse(await readJsonBody(request));
          const deleted = await timeSpan(telemetry, 'd1', () =>
            wikiWriteService.deleteEntity({
              entityType,
              entityId,
              expectedParentRevisionId: asRevisionId(body.expected_parent_revision_id),
              summary: body.summary,
              changeKind: body.change_kind,
              includeInDigest: body.include_in_digest,
              author: principalToRevisionAuthor(auth.principal),
            })
          );
          telemetry?.setBundleRevision(deleted.revision.revision_id);
          return jsonResponse(deleted, 200);
        }
      }

      if (method === 'POST' && segments.length === 5 && segments[4] === 'restore') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const entityType = parseEntityTypeParam(decodeSegment(segments[2]));
        const entityId = decodeSegment(segments[3]);
        const body = EntityRestoreInputSchema.parse(await readJsonBody(request));
        const restored = await timeSpan(telemetry, 'd1', () =>
          wikiWriteService.restoreEntity({
            entityType,
            entityId,
            expectedParentRevisionId: asRevisionId(body.expected_parent_revision_id),
            data: body.data,
            summary: body.summary,
            changeKind: body.change_kind,
            includeInDigest: body.include_in_digest,
            author: principalToRevisionAuthor(auth.principal),
          })
        );
        telemetry?.setBundleRevision(restored.revision.revision_id);
        return jsonResponse(restored, 200);
      }
    }

    if (method === 'GET' && pathname === '/api/revisions') {
      requireMinRole(auth.principal, 'viewer', {
        allowAgentScopes: ['write_batch'],
        telemetry,
        bearerRejected: auth.bearerRejected,
      });
      const query: RevisionQuery = {};

      const entityTypeRaw = url.searchParams.get('entity_type');
      if (entityTypeRaw) {
        query.entity_type = parseEntityTypeParam(entityTypeRaw);
      }
      const entityIdRaw = url.searchParams.get('entity_id');
      if (entityIdRaw) {
        query.entity_id = entityIdRaw;
      }
      const batchIdRaw = url.searchParams.get('batch_id');
      if (batchIdRaw) {
        query.batch_id = asBatchId(batchIdRaw);
      }
      const authorTypeRaw = url.searchParams.get('author_type');
      if (authorTypeRaw) {
        query.author_type = AuthorTypeSchema.parse(authorTypeRaw);
      }
      const changeKindRaw = url.searchParams.get('change_kind') ?? url.searchParams.get('kind');
      if (changeKindRaw) {
        query.change_kind = ChangeKindSchema.parse(changeKindRaw);
      }
      const fromRaw = url.searchParams.get('from')?.trim();
      if (fromRaw) {
        query.from = fromRaw;
      }
      const toRaw = url.searchParams.get('to')?.trim();
      if (toRaw) {
        query.to = toRaw;
      }
      const cursorRaw = url.searchParams.get('cursor');
      if (cursorRaw) {
        query.cursor = asRevisionId(parsePositiveInt(cursorRaw, 'cursor'));
      }
      const limitRaw = url.searchParams.get('limit');
      if (limitRaw) {
        query.limit = parsePositiveInt(limitRaw, 'limit');
      }

      const listed = await timeSpan(telemetry, 'd1', () => bundleReadService.listRevisions(query));
      return jsonResponse(listed, 200, { 'cache-control': 'private, no-store' });
    }

    if (method === 'GET' && segments.length === 3 && segments[0] === 'api' && segments[1] === 'revisions') {
      if (mode !== 'public') {
        requireMinRole(auth.principal, 'viewer', {
          allowAgentScopes: ['write_batch', 'read_backup'],
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
      }
      const revisionId = asRevisionId(parsePositiveInt(decodeSegment(segments[2]), 'revision_id'));
      const snapshot = await timeSpan(telemetry, 'd1', () =>
        bundleReadService.getRevisionSnapshot(revisionId)
      );
      return jsonResponse(snapshot, 200, { 'cache-control': 'private, no-store' });
    }

    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'revisions' &&
      segments[3] === 'revert'
    ) {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
      const revisionId = asRevisionId(parsePositiveInt(decodeSegment(segments[2]), 'revision_id'));
      const body = OptionalSummaryBodySchema.parse(await readJsonBody(request));
      const reverted = await timeSpan(telemetry, 'd1', () =>
        wikiWriteService.revertRevision({
          revisionId,
          summary: body.summary,
          author: principalToRevisionAuthor(auth.principal),
        })
      );
      telemetry?.setBundleRevision(reverted.revision.revision_id);
      return jsonResponse(reverted, 201);
    }

    if (
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'revisions' &&
      segments[3] === 'review'
    ) {
      if (method === 'POST') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const revisionId = asRevisionId(parsePositiveInt(decodeSegment(segments[2]), 'revision_id'));
        const body = StewardReviewInputSchema.parse(await readJsonBody(request));
        const stamped = await timeSpan(telemetry, 'd1', () =>
          wikiWriteService.markRevisionReviewed({
            revisionId,
            note: body.note ?? null,
            reviewer: principalToRevisionAuthor(auth.principal),
          })
        );
        return jsonResponse(stamped, 200);
      }
      if (method === 'DELETE') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const revisionId = asRevisionId(parsePositiveInt(decodeSegment(segments[2]), 'revision_id'));
        await timeSpan(telemetry, 'd1', () => wikiWriteService.clearRevisionReview({ revisionId }));
        return new Response(null, { status: 204 });
      }
    }

    if (method === 'POST' && pathname === '/api/batches') {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      requireMinRole(auth.principal, 'admin', {
        allowAgentScopes: ['write_batch'],
        adminForbiddenCode: 'FORBIDDEN',
        telemetry,
        bearerRejected: auth.bearerRejected,
      });
      const rawSubmission = await readJsonBody(request);
      const submission =
        tryFastValidateBatchSubmission(rawSubmission) ?? BatchSubmissionSchema.parse(rawSubmission);
      const committed = await timeSpan(telemetry, 'd1', () =>
        wikiWriteService.submitBatch({
          submission,
          author: principalToRevisionAuthor(auth.principal, submission.author_type),
          changesetVersionHeader: request.headers.get(KINLOOM_CHANGESET_VERSION_HEADER),
        })
      );
      telemetry?.setBundleRevision(committed.head_revision_id);
      return jsonResponse(committed, 201);
    }

    if (
      method === 'POST' &&
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'batches' &&
      segments[3] === 'revert'
    ) {
      enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
      requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
      const batchId = asBatchId(decodeSegment(segments[2]));
      const body = OptionalSummaryBodySchema.parse(await readJsonBody(request));
      const reverted = await timeSpan(telemetry, 'd1', () =>
        wikiWriteService.revertBatch({
          batchId,
          summary: body.summary,
          author: principalToRevisionAuthor(auth.principal),
        })
      );
      telemetry?.setBundleRevision(reverted.head_revision_id);
      return jsonResponse(reverted, 201);
    }

    if (
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'batches' &&
      segments[3] === 'review'
    ) {
      if (method === 'POST') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const batchId = asBatchId(decodeSegment(segments[2]));
        const body = StewardReviewInputSchema.parse(await readJsonBody(request));
        const stamped = await timeSpan(telemetry, 'd1', () =>
          wikiWriteService.markBatchReviewed({
            batchId,
            note: body.note ?? null,
            reviewer: principalToRevisionAuthor(auth.principal),
          })
        );
        return jsonResponse(stamped, 200);
      }
      if (method === 'DELETE') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', { telemetry, bearerRejected: auth.bearerRejected });
        const batchId = asBatchId(decodeSegment(segments[2]));
        await timeSpan(telemetry, 'd1', () => wikiWriteService.clearBatchReview({ batchId }));
        return new Response(null, { status: 204 });
      }
    }

    if (method === 'GET' && pathname === '/api/export/yaml') {
      requireMinRole(auth.principal, 'admin', {
        allowAgentScopes: ['read_backup'],
        adminForbiddenCode: 'FORBIDDEN',
        telemetry,
        bearerRejected: auth.bearerRejected,
      });
      const exported = await timeSpan(telemetry, 'bundle', () =>
        bundleReadService.exportYaml({
          ifNoneMatch: request.headers.get('if-none-match'),
          telemetry,
        })
      );
      const headers = buildExportHeaders(exported.etag, exported.head_revision_id);
      if (exported.status === 'not_modified') {
        return new Response(null, { status: 304, headers });
      }
      return jsonResponse(
        {
          head_revision_id: exported.head_revision_id,
          exported_at: exported.exported_at,
          files: exported.files,
        },
        200,
        headers
      );
    }

    if (method === 'GET' && pathname === '/api/export/snapshot') {
      requireMinRole(auth.principal, 'admin', {
        allowAgentScopes: ['read_backup'],
        adminForbiddenCode: 'FORBIDDEN',
        telemetry,
        bearerRejected: auth.bearerRejected,
      });
      const exported = await timeSpan(telemetry, 'bundle', () =>
        bundleReadService.exportSnapshot({
          ifNoneMatch: request.headers.get('if-none-match'),
          telemetry,
        })
      );
      const headers = buildExportHeaders(exported.etag, exported.head_revision_id);
      if (exported.status === 'not_modified') {
        return new Response(null, { status: 304, headers });
      }
      return jsonResponse(
        {
          head_revision_id: exported.head_revision_id,
          exported_at: exported.exported_at,
          snapshot: exported.snapshot,
        },
        200,
        headers
      );
    }

    return null;
  };
}
