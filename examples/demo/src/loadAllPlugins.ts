import type { KinloomUiPlugin } from '@kinloom/ui';

export async function loadAllDemoPlugins(): Promise<KinloomUiPlugin[]> {
  const [obsMod, financeMod, recipesMod, bookMod, storiesMod, webMcpMod] = await Promise.all([
    import('@kinloom/ui/plugins/observabilityStatsPlugin'),
    import('@kinloom/ui/plugins/openFinancePlugin'),
    import('@kinloom/ui/plugins/recipesPlugin'),
    import('@kinloom/ui/plugins/bookPublishingPlugin'),
    import('@kinloom/ui/plugins/storiesPlugin'),
    import('@kinloom/ui/plugins/webMcpPlugin'),
  ]);
  return [
    obsMod.createObservabilityStatsPlugin(),
    financeMod.createOpenFinancePlugin(),
    recipesMod.createRecipesUiPlugin(),
    bookMod.createBookPublishingPlugin(),
    storiesMod.createStoriesUiPlugin(),
    webMcpMod.createWebMcpPlugin({ enabled: true }),
  ];
}
