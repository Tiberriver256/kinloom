import { createCloudflareWorker } from '@kinloom/worker';
import { siteConfig } from './siteConfig.js';

// Keep the default starter bundle lean (~0.26 MiB gzipped, zero WASM) while `brand.dynamicOg` is false.
// When enabling `brand.dynamicOg: true` in `kinloom.config.yaml`, import `createResvgOgImageRasterizer`
// from `@kinloom/worker/og-resvg` and pass `ogImageRasterizer: createResvgOgImageRasterizer()` below.
// Admin Panel self-updates automatically select the `dynamic-og` release variant (~1.28 MiB gzipped)
// whenever `brand.dynamicOg: true` is active and switch back to standard when turned off. Uncached WASM
// rasterization can exceed the Cloudflare Workers Free Tier 10 ms CPU limit, so Workers Paid is recommended.
export default createCloudflareWorker({
  siteConfig,
  autoBootstrapD1: true,
});
