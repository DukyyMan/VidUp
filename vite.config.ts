import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' keeps the build fully portable: it works from GitHub Pages
// (user/organization or project pages) and from any static file host.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 2500,
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
  },
});
