import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // Preview hosts are dynamic (*.e2b.app), so accept any Host header.
    allowedHosts: true,
    // The browser is never in the sandbox: it calls /api on this origin
    // and Vite proxies through to the API process.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
    },
  },
  preview: { host: '0.0.0.0', port: 5173, allowedHosts: true },
});
