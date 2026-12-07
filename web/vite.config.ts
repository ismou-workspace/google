import { ismouFavicon } from '@ismou-workspace/ui/vite';
import { phosphorIcons } from '@ismou-workspace/ui/vite/phosphor-icons';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The Google Bridge API in development; in production it serves this client itself. */
const GOOGLE_API_URL = 'http://localhost:4400';

export default defineConfig({
  // Relative asset addresses: the server names the app's base path in `<base>`.
  base: './',
  plugins: [react(), tailwindcss(), ismouFavicon('google'), phosphorIcons()],
  server: {
    port: 5177,
    strictPort: true,
    proxy: {
      '/api': GOOGLE_API_URL,
      '/.well-known': GOOGLE_API_URL,
      '/icons': GOOGLE_API_URL,
    },
  },
});
