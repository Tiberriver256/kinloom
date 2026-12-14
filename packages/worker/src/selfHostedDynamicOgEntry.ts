import type { ExportedHandler, KinloomWorkerEnv } from './index.js';
import { createResvgOgImageRasterizer } from './ogResvgEntry.js';
import { createSelfHostedCloudflareWorker, type SelfHostedWorkerOverrides } from './selfHostedEntry.js';

/**
 * Creates a self-hosted Cloudflare Worker ES module handler (`{ fetch, scheduled }`)
 * wired with `@resvg/resvg-wasm` dynamic Open Graph PNG rasterization when
 * `siteConfig.brand.dynamicOg` is enabled.
 *
 * Packaged into the `dynamic-og` release variant (`kinloom-worker-dynamic-og-vX.Y.Z.mjs`
 * plus companion `kinloom-resvg-vX.Y.Z.wasm`) so self-updates preserve dynamic OG card
 * rendering without bloating standard (`brand.dynamicOg: false`) Worker bundles.
 */
export function createSelfHostedDynamicOgCloudflareWorker(
  overrides?: SelfHostedWorkerOverrides
): ExportedHandler<KinloomWorkerEnv> {
  return createSelfHostedCloudflareWorker({
    ...overrides,
    ogImageRasterizer: overrides?.ogImageRasterizer ?? createResvgOgImageRasterizer(),
  });
}

const defaultSelfHostedDynamicOgWorker: ExportedHandler<KinloomWorkerEnv> =
  createSelfHostedDynamicOgCloudflareWorker();

export default defaultSelfHostedDynamicOgWorker;
