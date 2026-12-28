import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const BFF = process.env.BFF_URL ?? 'http://localhost:8099';

export default defineConfig({
  plugins: [react()],
  // Relative base so assets resolve under the Home Assistant ingress prefix
  // (/api/hassio_ingress/<token>/) as well as at the server root.
  base: './',
  build: {
    // Skylight D156 ships Android System WebView 95.
    target: 'chrome95',
    cssTarget: 'chrome95',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': { target: BFF, changeOrigin: true },
      '/ws': { target: BFF.replace(/^http/, 'ws'), ws: true },
    },
  },
});
