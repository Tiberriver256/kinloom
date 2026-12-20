import { index, type RouteConfig, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('api/search.json', 'routes/search.ts'),
  route('*', 'routes/docs-page.tsx'),
] satisfies RouteConfig;
