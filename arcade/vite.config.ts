import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: '../play',
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: 4190,
    strictPort: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4190,
  },
});
