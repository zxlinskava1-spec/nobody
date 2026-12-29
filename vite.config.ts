import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built assets load from Capacitor's WebView origin.
  base: './',
  server: { host: '0.0.0.0', port: 5173 },
  preview: { host: '0.0.0.0', port: 4173 },
  build: { target: 'es2022', sourcemap: false },
});
