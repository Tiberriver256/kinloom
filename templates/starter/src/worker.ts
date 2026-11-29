import { createCloudflareWorker } from '@kinloom/worker';
import { siteConfig } from './siteConfig.js';

export default createCloudflareWorker({
  siteConfig,
  autoBootstrapD1: true,
});
