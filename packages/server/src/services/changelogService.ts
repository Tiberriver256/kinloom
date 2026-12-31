import {
  type AdminChangelogsResponse,
  getBuiltinModuleChangelogs,
  KINLOOM_CORE_VERSION,
  type ModuleChangelog,
  ModuleChangelogSchema,
} from '@kinloom/core';
import type { KinloomServerPlugin } from '../http/pluginLifecycle.js';
import { KINLOOM_SERVER_VERSION } from '../version.js';

const MAX_CACHED_BUILTIN_CHANGELOG_SETS = 16;
const ModuleChangelogArraySchema = ModuleChangelogSchema.array();
const validatedBuiltinModulesCache = new Map<string, readonly ModuleChangelog[]>();

function getValidatedBuiltinModuleChangelogs(workerVersion: string | null): readonly ModuleChangelog[] {
  const cacheKey = `${KINLOOM_CORE_VERSION}\0${KINLOOM_SERVER_VERSION}\0${workerVersion ?? ''}`;
  const cached = validatedBuiltinModulesCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const validated = ModuleChangelogArraySchema.parse(
    getBuiltinModuleChangelogs({
      coreVersion: KINLOOM_CORE_VERSION,
      serverVersion: KINLOOM_SERVER_VERSION,
      workerVersion,
    })
  );
  if (validatedBuiltinModulesCache.size >= MAX_CACHED_BUILTIN_CHANGELOG_SETS) {
    const oldestKey = validatedBuiltinModulesCache.keys().next().value;
    if (oldestKey !== undefined) {
      validatedBuiltinModulesCache.delete(oldestKey);
    }
  }
  validatedBuiltinModulesCache.set(cacheKey, validated);
  return validated;
}

export interface ChangelogServiceDeps {
  readonly plugins: readonly KinloomServerPlugin[];
  readonly workerVersion?: string | null | undefined;
  readonly now?: (() => Date) | undefined;
}

export class ChangelogService {
  private readonly plugins: readonly KinloomServerPlugin[];
  private readonly workerVersion: string | null;
  private readonly now: () => Date;
  private cachedPlugins: readonly ModuleChangelog[] | null = null;

  constructor(deps: ChangelogServiceDeps) {
    this.plugins = deps.plugins;
    this.workerVersion = deps.workerVersion ?? null;
    this.now = deps.now ?? (() => new Date());
  }

  getChangelogs(): AdminChangelogsResponse {
    const modules = getValidatedBuiltinModuleChangelogs(this.workerVersion);
    if (this.cachedPlugins === null) {
      this.cachedPlugins = ModuleChangelogArraySchema.parse(
        this.plugins.map((plugin) => ({
          id: plugin.id,
          name: plugin.name,
          kind: 'server_plugin',
          current_version: plugin.version ?? KINLOOM_SERVER_VERSION,
          entries: plugin.changelog ? [...plugin.changelog] : [],
        }))
      );
    }

    return {
      generated_at: this.now().toISOString(),
      modules: [...modules],
      plugins: [...this.cachedPlugins],
    };
  }
}
