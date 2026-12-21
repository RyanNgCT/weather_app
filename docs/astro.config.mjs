import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import mermaid from 'astro-mermaid';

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
    mermaid(),
    starlight({
      title: 'Weather Starter',
    }),
  ],
});
