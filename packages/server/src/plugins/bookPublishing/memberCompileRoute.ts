import type { KinloomServerPluginRoute } from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import { jsonResponse } from '../../http/httpPrimitives.js';
import type { KinloomServerPorts } from '../../http/pluginLifecycle.js';
import { loadArchiveBundleFastForStatus, wrapBookRenderError } from './archiveReadiness.js';
import {
  inferDownloadFormatFromTrimPreset,
  normalizeBookRenderSpec,
  resolveMemberTrimPresetForFormat,
} from './artifactCache.js';
import { MemberCompileBookRequestSchema, type MemberCompileProgressEvent } from './httpRouteSchemas.js';
import { runMemberEpubCompile } from './memberCompileEpub.js';
import { runMemberPdfCompile } from './memberCompilePdf.js';
import { loadEffectiveConfigAndSecrets } from './pluginSettings.js';
import type { BookPublishingRuntimeContext } from './runtimeContext.js';
import { BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE, type BookDownloadFormat } from './types.js';

export function createMemberCompileRoute(runtime: BookPublishingRuntimeContext): KinloomServerPluginRoute {
  return {
    method: 'POST',
    pathPrefix: BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
    minRole: 'viewer',
    async handle(ctx): Promise<Response> {
      if (ctx.url.pathname.replace(/\/+$/, '') !== BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Route POST ${ctx.url.pathname} was not found.`);
      }
      let rawBody: unknown = {};
      try {
        const text = await ctx.request.text();
        rawBody = text.trim() ? JSON.parse(text) : {};
      } catch {
        throw new KinloomHttpError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
      }
      const parsed = MemberCompileBookRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new KinloomHttpError(
          422,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid member book compile request.'
        );
      }

      const wantsStream = (ctx.request.headers.get('accept') ?? '')
        .toLowerCase()
        .includes('application/x-ndjson');

      const runMemberCompile = async (
        emitProgress?: (evt: MemberCompileProgressEvent) => void
      ): Promise<Record<string, unknown>> => {
        const serverPorts = ctx.ports as KinloomServerPorts;
        const { config, secrets } = await loadEffectiveConfigAndSecrets(runtime, serverPorts);
        const requestedFormat = parsed.data.format;
        emitProgress?.({
          type: 'progress',
          stage: 'checking_cache',
          percent: 5,
          message: 'Checking archive & cached editions…',
        });
        const rawBundle = await loadArchiveBundleFastForStatus(serverPorts, ctx.siteConfig);
        const nowIso = serverPorts.clock.nowIso();
        const nowMs = Date.parse(nowIso) || Date.now();

        const resolvedTrimPreset = resolveMemberTrimPresetForFormat(
          requestedFormat,
          parsed.data.trimPreset,
          config.defaultTrimPreset
        );
        const effectiveFormat: BookDownloadFormat =
          requestedFormat ?? inferDownloadFormatFromTrimPreset(resolvedTrimPreset);

        const normalizedSpec = normalizeBookRenderSpec(
          {
            title: parsed.data.title,
            branchId: parsed.data.branchId,
            trimPreset: resolvedTrimPreset,
            edition: 'public',
            includeLiving: false,
            allowLivingPortraits: false,
            proofMarks: false,
          },
          config
        );

        if (effectiveFormat === 'epub') {
          return runMemberEpubCompile({
            runtime,
            ctx,
            serverPorts,
            rawBundle,
            nowIso,
            nowMs,
            normalizedSpec,
            requestedVolumeNumber: parsed.data.volumeNumber,
            emitProgress,
          });
        }

        return runMemberPdfCompile({
          runtime,
          ctx,
          serverPorts,
          config,
          secrets,
          rawBundle,
          nowIso,
          nowMs,
          normalizedSpec,
          effectiveFormat,
          requestedVolumeNumber: parsed.data.volumeNumber,
          emitProgress,
        });
      };

      if (!wantsStream) {
        const payload = await runMemberCompile();
        return jsonResponse(payload, 200, { 'cache-control': 'no-store' });
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const sendLine = (obj: unknown): void => {
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
            } catch {
              // Stream already closed by client.
            }
          };
          try {
            const payload = await runMemberCompile((evt) => {
              sendLine(evt);
            });
            sendLine({ type: 'result', data: payload });
          } catch (err) {
            const httpErr =
              err instanceof KinloomHttpError ? err : wrapBookRenderError('generating the family book', err);
            sendLine({
              type: 'error',
              status: httpErr.status,
              code: httpErr.code,
              message: httpErr.message,
            });
          } finally {
            try {
              controller.close();
            } catch {
              // Already closed.
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    },
  };
}
