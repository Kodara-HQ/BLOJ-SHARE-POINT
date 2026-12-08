import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Same-origin in development, exactly like Caddy in production.
      '/api': 'http://127.0.0.1:4000',
      // The (simulated, in development) ONLYOFFICE Document Server: npm run dev:docserver -w @dmcs/api
      '/office': 'http://127.0.0.1:8085',
      '/socket.io': { target: 'ws://127.0.0.1:4000', ws: true },
    },
  },
  build: {
    sourcemap: true,
  },
});
