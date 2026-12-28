import cloudflare from '@astrojs/cloudflare';
import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'server',
  site: 'https://lexer.news',
  trailingSlash: 'never',
  session: false,
  adapter: cloudflare({ imageService: 'passthrough' }),
  build: { inlineStylesheets: 'never' },
  server: { port: 4321 },
  vite: { build: { assetsInlineLimit: 0 } },
});
