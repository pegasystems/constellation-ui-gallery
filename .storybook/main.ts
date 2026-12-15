import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpack from 'webpack';
import remarkGfm from 'remark-gfm';
import type { StorybookConfig } from '@storybook/react-webpack5';

const localEnvPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env.local');
const localEnv = fs.existsSync(localEnvPath)
  ? Object.fromEntries(
      fs
        .readFileSync(localEnvPath, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && line.includes('='))
        .map((line) => {
          const separator = line.indexOf('=');
          return [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
        }),
    )
  : {};

const config: StorybookConfig = {
  core: {
    disableTelemetry: true,

    disableWhatsNewNotifications: true,
  },
  framework: '@storybook/react-webpack5',
  staticDirs: ['./static'],
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|jsx|mjs|ts|tsx)'],
  addons: [
    '@storybook/addon-a11y',
    '@storybook/addon-webpack5-compiler-babel',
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
  ],
  typescript: {
    check: false,
    reactDocgen: 'react-docgen-typescript',
  },
  webpackFinal: async (webpackConfig) => ({
    ...webpackConfig,
    plugins: [
      ...(webpackConfig.plugins || []),
      new webpack.DefinePlugin({
        'process.env.MAPBOX_PUBLIC_TOKEN': JSON.stringify(
          process.env.MAPBOX_PUBLIC_TOKEN || localEnv.MAPBOX_PUBLIC_TOKEN || '',
        ),
      }),
    ],
  }),
};

export default config;
