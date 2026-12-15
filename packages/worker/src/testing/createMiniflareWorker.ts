import { Miniflare, type MiniflareOptions } from 'miniflare';

type WorkerConfig = MiniflareOptions['workers'][number]['config'];
type WorkerEnvMap = NonNullable<WorkerConfig['env']>;
type WorkerModuleEntry = NonNullable<WorkerConfig['manifest']>['modules'][string];

export type MiniflareTestModule = WorkerModuleEntry;

export interface CreateMiniflareWorkerOptions {
  readonly name?: string;
  readonly compatibilityDate?: string;
  readonly mainModule?: string;
  readonly script?: string;
  readonly extraModules?: Readonly<Record<string, MiniflareTestModule>>;
  readonly d1Databases?: readonly string[] | Readonly<Record<string, string>>;
  readonly r2Buckets?: readonly string[] | Readonly<Record<string, string>>;
  readonly bindings?: Readonly<Record<string, string | number | boolean | null>>;
  readonly sendEmailBindings?: readonly string[];
  readonly resourcePersistencePath?: string;
}

const DEFAULT_FETCH_SCRIPT = 'export default { fetch() { return new Response("ok"); } };';

/**
 * Constructs a native Miniflare 5 instance with typed D1, R2, text/JSON,
 * Send Email, and extra ESM/Wasm modules without relying on v4 compat shims.
 */
export function createMiniflareWorker(options: CreateMiniflareWorkerOptions = {}): Miniflare {
  const mainModule = options.mainModule ?? 'index.mjs';
  const modules: Record<string, MiniflareTestModule> = {
    [mainModule]: {
      type: 'esm',
      contents: options.script ?? DEFAULT_FETCH_SCRIPT,
    },
    ...(options.extraModules ?? {}),
  };

  const env: WorkerEnvMap = {};

  if (options.d1Databases) {
    if (Array.isArray(options.d1Databases)) {
      for (const binding of options.d1Databases) {
        env[binding] = { type: 'd1', id: binding };
      }
    } else {
      for (const [binding, id] of Object.entries(options.d1Databases)) {
        env[binding] = { type: 'd1', id };
      }
    }
  }

  if (options.r2Buckets) {
    if (Array.isArray(options.r2Buckets)) {
      for (const binding of options.r2Buckets) {
        env[binding] = { type: 'r2', name: binding };
      }
    } else {
      for (const [binding, name] of Object.entries(options.r2Buckets)) {
        env[binding] = { type: 'r2', name };
      }
    }
  }

  if (options.bindings) {
    for (const [binding, value] of Object.entries(options.bindings)) {
      if (typeof value === 'string') {
        env[binding] = { type: 'text', value };
      } else {
        env[binding] = { type: 'json', value };
      }
    }
  }

  if (options.sendEmailBindings) {
    for (const binding of options.sendEmailBindings) {
      env[binding] = { type: 'send-email', dev: { remote: false } };
    }
  }

  const mfOptions: MiniflareOptions = {
    ...(options.resourcePersistencePath !== undefined
      ? { resourcePersistencePath: options.resourcePersistencePath }
      : {}),
    workers: [
      {
        config: {
          name: options.name ?? 'kinloom-test',
          compatibilityDate: options.compatibilityDate ?? '2026-08-06',
          manifest: {
            mainModule,
            modules,
          },
          env,
          exports: {},
        },
      },
    ],
  };

  return new Miniflare(mfOptions);
}
