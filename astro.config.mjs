// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  // The live domain (GitHub Pages). It turns on canonical URLs, the sitemap and structured data.
  site: 'https://summit4312.com',
  output: 'static',
  trailingSlash: 'always',
  build: {
    // /room/ → /room/index.html. GitHub Pages serves a folder's index.html on its own.
    format: 'directory',
    // The whole stylesheet is a few KB: inlining it removes the only render-blocking request.
    inlineStylesheets: 'always',
  },
  devToolbar: { enabled: false },
});
