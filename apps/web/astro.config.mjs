import cloudflare from '@astrojs/cloudflare';
import { defineConfig } from 'astro/config';

export default defineConfig({
  output: 'server',
  site: 'https://lexer.news',
  trailingSlash: 'never',
  session: false,
  // Keeps the space between neighbouring elements, so text reads right without styles.
  compressHTML: true,
  // The toolbar needs inline styles, which the Content Security Policy blocks.
  devToolbar: { enabled: false },
  adapter: cloudflare({
    imageService: 'passthrough',
    // Preview defaults to `.wrangler/state`. Playwright sets this so e2e uses its own folder.
    ...(process.env.LEXER_E2E_PERSIST ? { persistState: { path: process.env.LEXER_E2E_PERSIST } } : {}),
  }),
  build: { inlineStylesheets: 'never' },
  server: { port: 4321 },
  vite: { build: { assetsInlineLimit: 0 } },
});
