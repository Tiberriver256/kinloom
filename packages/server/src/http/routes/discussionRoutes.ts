import {
  CompleteResearchRequestInputSchema,
  CreateDiscussionReplyInputSchema,
  CreateDiscussionThreadInputSchema,
  type DiscussionEntityType,
  DiscussionEntityTypeSchema,
  type DiscussionThreadStatus,
  DiscussionThreadStatusSchema,
} from '@kinloom/core';
import { z } from 'zod';
import { KinloomHttpError } from '../../errors.js';
import type { DiscussionService } from '../../services/discussionService.js';
import { enforceCsrfOrigin, requireMinRole } from '../authMiddleware.js';
import { decodeSegment, type HttpRouteHandler, jsonResponse, readJsonBody } from '../httpPrimitives.js';
import { timeSpan } from '../pluginLifecycle.js';

const DiscussionPreferencesBodySchema = z
  .object({
    research_email_opt_out: z.boolean().optional(),
    discussion_reply_email_opt_out: z.boolean().optional(),
    research_request_alert_opt_out: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.research_email_opt_out !== undefined ||
      value.discussion_reply_email_opt_out !== undefined ||
      value.research_request_alert_opt_out !== undefined,
    { message: 'At least one email preference must be provided.' }
  );

const OPT_OUT_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
};

const MAX_PUBLIC_OPT_OUT_BODY_BYTES = 8 * 1024;

export interface DiscussionRouteHandlerDeps {
  readonly discussionService: DiscussionService;
  readonly mode?: 'private' | 'public';
}

function parseDiscussionEntityType(raw: string): DiscussionEntityType {
  const parsed = DiscussionEntityTypeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Unsupported discussion entity type '${raw}'.`);
  }
  return parsed.data;
}

function parseOptionalResearchStatus(raw: string | null): DiscussionThreadStatus | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = DiscussionThreadStatusSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Unsupported research request status '${raw}'.`);
  }
  return parsed.data;
}

function prefersJson(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

function renderOptOutHtml(title: string, message: string, status: number): Response {
  const html = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    '<style>body{margin:0;padding:40px 16px;background:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.6}main{max-width:520px;margin:0 auto;padding:28px 24px;background:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px}h1{margin:0 0 12px 0;font-family:Georgia,serif;font-size:24px;color:#1B2A41}p{margin:0;font-size:16px}</style>',
    '</head>',
    '<body>',
    `<main><h1>${title}</h1><p>${message}</p></main>`,
    '</body>',
    '</html>',
  ].join('');
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...OPT_OUT_SECURITY_HEADERS,
    },
  });
}

type ExtractOptOutTokenResult =
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly status: 413 };

async function readRequestBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const rawContentLength = request.headers.get('content-length')?.trim();
  if (rawContentLength) {
    const declared = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function extractOptOutToken(request: Request, url: URL): Promise<ExtractOptOutTokenResult> {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken) {
    return { ok: true, token: queryToken };
  }
  if (request.method.toUpperCase() !== 'POST') {
    return { ok: true, token: '' };
  }
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_OPT_OUT_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const body = JSON.parse(text) as { token?: unknown };
      return { ok: true, token: typeof body.token === 'string' ? body.token.trim() : '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_OPT_OUT_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const params = new URLSearchParams(text);
      return { ok: true, token: params.get('token')?.trim() ?? '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  return { ok: true, token: '' };
}

export function createDiscussionRouteHandler(deps: DiscussionRouteHandlerDeps): HttpRouteHandler {
  const { discussionService, mode = 'private' } = deps;

  return async (ctx) => {
    const { request, url, pathname, method, segments, auth, telemetry } = ctx;

    // 1. Signed one-click discussion/research email opt-out (GET & POST, public, token-authenticated)
    if ((method === 'GET' || method === 'POST') && pathname === '/api/discussions/email-opt-out') {
      const extracted = await extractOptOutToken(request, url);
      if (!extracted.ok) {
        if (prefersJson(request)) {
          return jsonResponse(
            {
              error: {
                code: 'PAYLOAD_TOO_LARGE',
                message: 'Request body exceeds the 8 KiB limit.',
              },
            },
            413,
            OPT_OUT_SECURITY_HEADERS
          );
        }
        return renderOptOutHtml(
          'Request too large',
          'The request payload is too large. Please use the unsubscribe link directly from your email.',
          413
        );
      }
      const token = extracted.token;
      let optOutResult: { readonly opted_out: true; readonly category: string };
      try {
        optOutResult = await timeSpan(telemetry, 'd1', () =>
          discussionService.applyEmailOptOutToken({
            token,
            requestOrigin: url.origin,
          })
        );
      } catch (error) {
        if (error instanceof KinloomHttpError && error.status === 400) {
          if (prefersJson(request)) {
            return jsonResponse(
              { error: { code: error.code, message: error.message } },
              400,
              OPT_OUT_SECURITY_HEADERS
            );
          }
          return renderOptOutHtml(
            'Invalid or expired link',
            'This email preference link is invalid or has expired. Sign in to the archive to update your email preferences.',
            400
          );
        }
        throw error;
      }

      if (prefersJson(request)) {
        return jsonResponse(optOutResult, 200, OPT_OUT_SECURITY_HEADERS);
      }
      const categoryMessage =
        optOutResult.category === 'discussion_reply'
          ? 'You will no longer receive discussion reply alert emails from this archive. You can turn them back on anytime after signing in.'
          : optOutResult.category === 'research_request_alert'
            ? 'You will no longer receive new research request alert emails from this archive. You can turn them back on anytime after signing in.'
            : 'You will no longer receive research request completion emails from this archive. You can turn them back on anytime after signing in.';
      return renderOptOutHtml('Email notifications turned off', categoryMessage, 200);
    }

    // 2. Signed-in user discussion email preferences
    if (pathname === '/api/discussions/preferences') {
      if (method === 'GET') {
        requireMinRole(auth.principal, 'viewer', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const prefs = await timeSpan(telemetry, 'd1', () =>
          discussionService.getUserPreferences(auth.principal)
        );
        return jsonResponse(prefs, 200, { 'cache-control': 'private, no-store' });
      }
      if (method === 'POST') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'viewer', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const body = DiscussionPreferencesBodySchema.parse(await readJsonBody(request));
        const prefs = await timeSpan(telemetry, 'd1', () =>
          discussionService.updateUserPreferences({
            principal: auth.principal,
            researchEmailOptOut: body.research_email_opt_out,
            discussionReplyEmailOptOut: body.discussion_reply_email_opt_out,
            researchRequestAlertOptOut: body.research_request_alert_opt_out,
          })
        );
        return jsonResponse(prefs, 200, { 'cache-control': 'private, no-store' });
      }
    }

    // 3. Discussion thread & comment endpoints (/api/discussions/...)
    if (segments[0] === 'api' && segments[1] === 'discussions') {
      // POST /api/discussions/threads/:threadId/replies
      if (
        method === 'POST' &&
        segments.length === 5 &&
        segments[2] === 'threads' &&
        segments[4] === 'replies'
      ) {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'viewer', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const threadId = decodeSegment(segments[3]);
        const body = CreateDiscussionReplyInputSchema.parse(await readJsonBody(request));
        const comment = await timeSpan(telemetry, 'd1', () =>
          discussionService.addReply({
            threadId,
            input: body,
            principal: auth.principal,
            requestOrigin: url.origin,
            waitUntil: ctx.waitUntil,
          })
        );
        return jsonResponse({ comment }, 201);
      }

      // DELETE /api/discussions/comments/:commentId
      if (method === 'DELETE' && segments.length === 4 && segments[2] === 'comments') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'viewer', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const commentId = decodeSegment(segments[3]);
        const result = await timeSpan(telemetry, 'd1', () =>
          discussionService.deleteComment({
            commentId,
            principal: auth.principal,
          })
        );
        return jsonResponse(result, 200);
      }

      // GET /api/discussions/:entityType/:entityId
      if (method === 'GET' && segments.length === 4) {
        if (mode !== 'public') {
          requireMinRole(auth.principal, 'viewer', {
            allowAgentScopes: ['write_batch', 'read_backup'],
            telemetry,
            bearerRejected: auth.bearerRejected,
          });
        }
        const entityType = parseDiscussionEntityType(decodeSegment(segments[2]));
        const entityId = decodeSegment(segments[3]);
        const listed = await timeSpan(telemetry, 'd1', () =>
          discussionService.listEntityDiscussions({
            entityType,
            entityId,
            principal: auth.principal,
          })
        );
        return jsonResponse(listed, 200, { 'cache-control': 'private, no-store' });
      }

      // POST /api/discussions/:entityType/:entityId/threads
      if (method === 'POST' && segments.length === 5 && segments[4] === 'threads') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'viewer', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const entityType = parseDiscussionEntityType(decodeSegment(segments[2]));
        const entityId = decodeSegment(segments[3]);
        const body = CreateDiscussionThreadInputSchema.parse(await readJsonBody(request));
        const thread = await timeSpan(telemetry, 'd1', () =>
          discussionService.createThread({
            entityType,
            entityId,
            input: body,
            principal: auth.principal,
            requestOrigin: url.origin,
            waitUntil: ctx.waitUntil,
          })
        );
        return jsonResponse({ thread }, 201);
      }
    }

    // 4. Researcher Queue endpoints (/api/research-requests...) — editor and admin only
    if (segments[0] === 'api' && segments[1] === 'research-requests') {
      if (method === 'GET' && segments.length === 3 && segments[2] === 'counts') {
        requireMinRole(auth.principal, 'editor', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const counts = await timeSpan(telemetry, 'd1', () =>
          discussionService.getResearchRequestCounts(auth.principal)
        );
        return jsonResponse({ counts }, 200, { 'cache-control': 'private, no-store' });
      }

      if (method === 'GET' && segments.length === 2) {
        requireMinRole(auth.principal, 'editor', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const status = parseOptionalResearchStatus(url.searchParams.get('status'));
        const queue = await timeSpan(telemetry, 'd1', () =>
          discussionService.listResearchRequests({
            status,
            principal: auth.principal,
          })
        );
        return jsonResponse(queue, 200, { 'cache-control': 'private, no-store' });
      }

      if (method === 'POST' && segments.length === 4 && segments[3] === 'claim') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const threadId = decodeSegment(segments[2]);
        const thread = await timeSpan(telemetry, 'd1', () =>
          discussionService.claimResearchRequest({
            threadId,
            principal: auth.principal,
          })
        );
        return jsonResponse({ thread }, 200);
      }

      if (method === 'POST' && segments.length === 4 && segments[3] === 'complete') {
        enforceCsrfOrigin(request, url, auth.authMethod, telemetry);
        requireMinRole(auth.principal, 'editor', {
          telemetry,
          bearerRejected: auth.bearerRejected,
        });
        const threadId = decodeSegment(segments[2]);
        const body = CompleteResearchRequestInputSchema.parse(await readJsonBody(request));
        const result = await timeSpan(telemetry, 'd1', () =>
          discussionService.completeResearchRequest({
            threadId,
            input: body,
            principal: auth.principal,
            requestOrigin: url.origin,
          })
        );
        return jsonResponse(result, 200);
      }
    }

    return null;
  };
}
