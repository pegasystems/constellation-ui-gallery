import remarkGfm from 'remark-gfm';
import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  core: {
    disableTelemetry: true,

    disableWhatsNewNotifications: true,
  },
  framework: '@storybook/react-vite',
  staticDirs: ['./static'],
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: [
    '@storybook/addon-a11y',
    {
      name: '@storybook/addon-docs',
      options: {
        mdxPluginOptions: {
          mdxCompileOptions: {
            remarkPlugins: [remarkGfm],
          },
        },
      },
    },
    '@storybook/addon-vitest',
  ],
  typescript: {
    check: false,
  },
  viteFinal: async (viteConfig) => {
    viteConfig.build ??= {};
    // The gallery bundles heavy libraries (ArcGIS, TipTap, ReactFlow), so large chunks are expected
    viteConfig.build.chunkSizeWarningLimit = 10000;
    viteConfig.build.rolldownOptions = {
      ...viteConfig.build.rolldownOptions,
      onLog(level, log, defaultHandler) {
        // Third-party "use client" directives and import cycles inside Storybook/ArcGIS are not actionable here
        if (log.code === 'MODULE_LEVEL_DIRECTIVE' || log.code === 'INEFFECTIVE_CHUNK_OPTIMIZATION') return;
        defaultHandler(level, log);
      },
    };
    return viteConfig;
  },
};

export default config;
