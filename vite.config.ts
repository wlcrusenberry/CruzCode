import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// The window (index.html) and the artifact preview sandbox (preview.html) are built into app/dist,
// which the engine serves on 127.0.0.1. `npm run dev` proxies the API to a running engine.
export default defineConfig({
  root: 'app',
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@engine': path.resolve(import.meta.dirname, 'engine') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { main: path.resolve(import.meta.dirname, 'app/index.html'), preview: path.resolve(import.meta.dirname, 'app/preview.html') } },
  },
  server: {
    port: 5317,
    proxy: { '/api': 'http://127.0.0.1:47321', '/events': 'http://127.0.0.1:47321', '/p/': 'http://127.0.0.1:47321' },
  },
});
