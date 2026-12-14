import type { KinloomUiPlugin } from '@kinloom/ui';

export type BackendMode = 'static' | 'http';

export interface DemoPluginConfig {
  readonly backendMode: BackendMode;
  readonly baseUrl: string;
  readonly hasStaticBook: boolean;
  readonly demoPluginEnabled: boolean;
  readonly recipesPluginEnabled: boolean;
  readonly allPluginsEnabled: boolean;
}

export interface PluginLoadBatchResult {
  readonly plugins: readonly KinloomUiPlugin[];
  readonly errors: readonly unknown[];
}

const loadBookPublishing = () => import('@kinloom/ui/plugins/bookPublishingPlugin');
const loadRecipes = () => import('@kinloom/ui/plugins/recipesPlugin');

function buildDemoPluginTasks(config: DemoPluginConfig): Array<Promise<KinloomUiPlugin>> {
  const tasks: Array<Promise<KinloomUiPlugin>> = [
    import('@kinloom/ui/plugins/narrativeAudioPlugin').then((m) => m.createNarrativeAudioPlugin()),
  ];
  if (config.backendMode === 'static' && !config.allPluginsEnabled && config.hasStaticBook) {
    tasks.push(
      loadBookPublishing().then((m) =>
        m.createBookPublishingPlugin({
          client: m.createStaticBookPublishingClient({ baseUrl: config.baseUrl }),
        })
      )
    );
  }
  if (config.demoPluginEnabled) {
    tasks.push(import('./demoStoryPlugin.js').then((m) => m.demoStoryPlugin));
  }
  if (config.allPluginsEnabled) {
    tasks.push(
      import('@kinloom/ui/plugins/observabilityStatsPlugin').then((m) => m.createObservabilityStatsPlugin()),
      import('@kinloom/ui/plugins/openFinancePlugin').then((m) => m.createOpenFinancePlugin()),
      loadRecipes().then((m) => m.createRecipesUiPlugin()),
      loadBookPublishing().then((m) => m.createBookPublishingPlugin()),
      import('@kinloom/ui/plugins/webMcpPlugin').then((m) => m.createWebMcpPlugin({ enabled: true }))
    );
  } else if (config.recipesPluginEnabled) {
    tasks.push(loadRecipes().then((m) => m.createRecipesUiPlugin()));
  }
  return tasks;
}

export async function loadDemoPlugins(config: DemoPluginConfig): Promise<PluginLoadBatchResult> {
  const results = await Promise.allSettled(buildDemoPluginTasks(config));
  const plugins: KinloomUiPlugin[] = [];
  const errors: unknown[] = [];
  for (const result of results) {
    if (result.status === 'fulfilled') {
      plugins.push(result.value);
    } else {
      errors.push(result.reason);
    }
  }
  return { plugins, errors };
}
