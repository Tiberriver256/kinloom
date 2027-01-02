import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  build: {
    target: ['es2020', 'safari14'],
    rolldownOptions: {
      treeshake: {
        moduleSideEffects(rawId) {
          const id = rawId.replaceAll('\\', '/');
          if (/\.css(?:$|\?)/.test(id) || /\/browserCompat\.(?:js|ts)(?:$|\?)/.test(id)) {
            return true;
          }
          if (id.includes('/@kinloom/core/dist/') || id.includes('/@kinloom/ui/dist/')) {
            return false;
          }
          return undefined;
        },
      },
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-maplibre', test: /node_modules[\\/]maplibre-gl/, priority: 30 },
            {
              name: 'vendor-react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-router',
              test: /node_modules[\\/](?:react-router|cookie|set-cookie-parser)/,
              priority: 30,
            },
            { name: 'vendor-zod', test: /node_modules[\\/]zod/, priority: 30 },
            { name: 'vendor-xstate', test: /node_modules[\\/]xstate/, priority: 30 },
          ],
        },
      },
    },
  },
});
