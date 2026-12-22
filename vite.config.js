import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built dist/ also works straight off the filesystem
  // or from a GitHub Pages project URL, not just from a server root.
  base: './',
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
