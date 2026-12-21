import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  vite: {
    environments: {
      prerender: {
        resolve: {
          // Bundle Astro's cookie dependency instead of resolving Express's version at runtime.
          noExternal: ['cookie'],
        },
      },
    },
  },
  integrations: [
    starlight({
      title: 'Weather Starter',
    }),
  ],
});
