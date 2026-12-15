import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

// Dedicated Support Desk plugin:
// - Dev mode (:5176): blocks /api/admin/* (404) and serves support.html for SPA routes
// - Build mode: outputs dist-support/index.html for support.atechconsult.com
function supportEntryPlugin(): Plugin {
  return {
    name: 'support-entry-plugin',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || '/';

        // Hard-block Admin API on the Support Desk dev server
        if (/^\/api\/admin(\/|\?|$)/.test(url)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: 'Not Found' }));
          return;
        }

        const isAssetOrApi =
          url.startsWith('/api') ||
          url.startsWith('/uploads') ||
          url.startsWith('/ws') ||
          url.startsWith('/src/') ||
          url.startsWith('/@') ||
          url.startsWith('/node_modules') ||
          url.startsWith('/fonts/') ||
          url.startsWith('/images/') ||
          /\.[a-zA-Z0-9]+(\?.*)?$/.test(url);

        if (!isAssetOrApi) {
          req.url = '/support.html';
        }
        next();
      });
    },
    closeBundle() {
      const outDir = path.resolve(import.meta.dirname, 'dist-support');
      const builtHtml = path.join(outDir, 'support.html');
      const targetIndex = path.join(outDir, 'index.html');
      if (fs.existsSync(builtHtml)) {
        fs.renameSync(builtHtml, targetIndex);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), supportEntryPlugin()],
  server: {
    host: true,
    port: 5176,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        ws: true,
        timeout: 600000,
        proxyTimeout: 600000,
        headers: {
          'X-Portal-Surface': 'support',
        },
      },
      '/uploads': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist-support',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 600,
    reportCompressedSize: true,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'support.html'),
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('lucide-react')) return 'vendor-icons';
            if (id.includes('react-router-dom') || id.includes('react-dom') || id.includes('react')) {
              return 'vendor-framework';
            }
            return 'vendor-misc';
          }
        },
      },
    },
  },
});
