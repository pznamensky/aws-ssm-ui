import { defineConfig } from 'vite';
import { REGIONS } from './src/config.ts';

export default defineConfig(({ command }) => ({
  plugins: [{
    name: 'aws-csp',
    transformIndexHtml(html) {
      const endpoints = REGIONS.flatMap(([region]) => [`https://secretsmanager.${region}.amazonaws.com`, `https://sts.${region}.amazonaws.com`]).join(' ');
      return html.replace('__AWS_CONNECT_SOURCES__', endpoints + (command === 'serve' ? ' ws://127.0.0.1:5173' : '')).replace('__STYLE_POLICY__', command === 'serve' ? "'self' 'unsafe-inline'" : "'self'");
    },
  }],
  server: { strictPort: true },
  preview: { strictPort: true },
  build: { sourcemap: false },
}));
