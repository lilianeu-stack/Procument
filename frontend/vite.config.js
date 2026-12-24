import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const frontendRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, frontendRoot, '');
  const apiTarget = process.env.API_PROXY_TARGET || env.API_PROXY_TARGET || 'http://localhost:4000';

  return {
    plugins: [react()],
    server: {
      port: 5173,
      // Signed response links are opened through the public tunnel. A dropped
      // HMR websocket makes Vite issue a full page reload, which wipes a typed
      // answer mid-comment. These links are a published form, not a live dev
      // session, so HMR is disabled to keep the form stable.
      hmr: false,
      // Signed email links are opened from the public tunnel/domain, which is a
      // different Host header than localhost. Vite blocks unknown hosts by default.
      allowedHosts: true,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/socket.io': { target: apiTarget, changeOrigin: true, ws: true }
      }
    },
    preview: {
      // Keep the published origin on 5173 so the existing tunnel and port
      // mapping do not need to change. This serves dist/ without /@vite/client.
      port: 5173,
      strictPort: true,
      allowedHosts: true,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/socket.io': { target: apiTarget, changeOrigin: true, ws: true }
      }
    }
  };
});
