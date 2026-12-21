import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import mermaid from 'astro-mermaid';

export default defineConfig({
  // Documentation is mounted beneath /docs/ by the Express server.
  base: '/docs',
  // Add the final production `site` URL here once it is chosen.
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
      components: {
        // Adds a "Back to app" link beside the site title on every page, including mobile.
        SiteTitle: './src/components/SiteTitle.astro',
      },
      sidebar: [
        { label: 'Overview', slug: '' },
        {
          label: 'Guides',
          items: [
            { label: 'Getting started', slug: 'getting-started' },
            { label: 'Using the app', slug: 'guides/using-the-app' },
          ],
        },
        {
          label: 'Architecture',
          items: [
            { label: 'System overview', slug: 'architecture/overview' },
            { label: 'Backend and weather provider', slug: 'architecture/backend' },
            { label: 'Frontend and themes', slug: 'architecture/frontend' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'HTTP API', slug: 'reference/api' },
            { label: 'Data model', slug: 'reference/data-model' },
          ],
        },
        { label: 'Development', slug: 'development' },
        { label: 'Deployment', slug: 'deployment' },
      ],
    }),
  ],
});
