import { defineConfig } from 'vite';

// Relative base: the site works under https://<user>.github.io/<any-repo-name>/ without knowing the name.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
});
