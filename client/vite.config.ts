import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.VITE_SERVER_URL ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Same-origin in dev: the browser talks to Vite, Vite forwards API and WebSocket traffic to the server.
    proxy: {
      '/api': target,
      '/socket.io': { target, ws: true },
    },
  },
});
