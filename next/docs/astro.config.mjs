import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import mermaid from 'astro-mermaid';

export default defineConfig({
  site: 'https://docs.plyr.fm',
  integrations: [
    mermaid({ autoTheme: true, mermaidConfig: { fontFamily: "'Plyr Comic', system-ui, sans-serif", flowchart: { curve: 'basis' } } }),
    starlight({
      title: 'plyr.fm',
      favicon: '/favicon.ico',
      customCss: ['./src/styles/custom.css'],
      social: [{ icon: 'github', label: 'source', href: 'https://github.com/zzstoatzz/plyr.fm' }],
      sidebar: [
        { slug: 'listeners' },
        { slug: 'artists' },
        { slug: 'agents' },
        { slug: 'moderation' },
        {
          label: 'developers',
          items: [
            { slug: 'developers', label: 'overview' },
            { slug: 'developers/how-it-works' },
            { slug: 'developers/quickstart' },
            { slug: 'developers/auth' },
            { slug: 'developers/xrpc' },
            { slug: 'developers/python' },
            { slug: 'lexicons' },
          ],
        },
        { slug: 'troubleshooting' },
        { slug: 'glossary' },
        { slug: 'contributing' },
        { label: 'legal', collapsed: true, items: [{ slug: 'legal/privacy' }, { slug: 'legal/terms' }] },
      ],
    }),
  ],
});
