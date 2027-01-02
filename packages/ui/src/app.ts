// Browser compatibility shim (must run before any component, hook, or helper executes)
import { installBrowserCompat } from './browser/browserCompat.js';

installBrowserCompat();

export type {
  CreatedAgentTokenResponse,
  CreatedInviteResponse,
  HttpWikiDataSourceOptions,
  PublicAgentTokenRecord,
} from './adapters/httpWikiDataSource.js';
export {
  ApiClientError,
  createHttpWikiDataSource,
  HttpWikiDataSource,
} from './adapters/httpWikiDataSource.js';
export {
  createStaticArchiveDataSource,
  StaticDemoDataSource,
} from './adapters/staticDemoDataSource.js';
export { installGlobalErrorHandlers } from './browser/clientTelemetry.js';
export { registerKinloomServiceWorker } from './browser/registerServiceWorker.js';
export type { KinloomAppProps } from './KinloomApp.js';
export { KinloomApp } from './KinloomApp.js';
export type { KinloomUiPlugin, KinloomUiPluginRoute } from './plugins/types.js';
