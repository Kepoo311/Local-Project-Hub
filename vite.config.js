import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API_TARGET = 'http://127.0.0.1:4174';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // The browser only ever talks to 5173, so dev requests keep the dev
      // origin; changeOrigin makes the Host check in TECH_SPEC §8.1 accept them.
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
});
