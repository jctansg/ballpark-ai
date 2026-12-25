// @ts-check
import { defineConfig } from 'astro/config';

/*
 * Static site: Astro builds the localized pages into dist/. The small Worker
 * (worker/index.js) serves dist/ and answers POST /api/guess for the crowd.
 * Canonical origin and base path match the other -ai tools on GitHub Pages.
 */
export default defineConfig({
  site: 'https://jctansg.github.io',
  base: '/ballpark-ai',
  output: 'static',
});
