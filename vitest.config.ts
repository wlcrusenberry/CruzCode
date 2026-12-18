// Interface tests: React components and the store, in jsdom. Run with `npm run test:ui` (part of the release gate).
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@engine': path.resolve(import.meta.dirname, 'engine') } },
  test: {
    root: 'app',
    include: ['test/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['test/setup.ts'],
    css: false,
    testTimeout: 20000,
  },
});
