import type { KinloomServerPluginRoute } from '@kinloom/core';
import { createAdminBookPublishingRoutes } from './adminRoutes.js';
import { createFulfillmentRoutes } from './fulfillmentRoutes.js';
import { createMediaArtifactAndWebhookRoutes } from './mediaArtifactWebhookRoutes.js';
import { createMemberCompileRoute } from './memberCompileRoute.js';
import { createMemberStatusRoute } from './memberStatusRoute.js';
import type { BookPublishingRuntimeContext } from './runtimeContext.js';

export function createBookPublishingHttpRoutes(
  runtime: BookPublishingRuntimeContext
): KinloomServerPluginRoute[] {
  return [
    ...createAdminBookPublishingRoutes(runtime),
    createMemberStatusRoute(runtime),
    createMemberCompileRoute(runtime),
    ...createFulfillmentRoutes(runtime),
    ...createMediaArtifactAndWebhookRoutes(runtime),
  ];
}
