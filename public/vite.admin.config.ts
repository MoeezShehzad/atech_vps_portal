import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

// Dedicated Admin Control Center plugin:
// - Dev mode (:5175): blocks /api/support/* (404) and serves admin.html for SPA routes
// - Build mode: outputs dist-admin/index.html for admin.atechconsult.com
function adminEntryPlugin(): Plugin {
  return {
    name: 'admin-entry-plugin',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url || '/';

        // Keep support desk API isolated on support.atechconsult.com (:5176)
        if (/^\/api\/support(\/|\?|$)/.test(url)) {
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
          req.url = '/admin.html';
        }
        next();
      });
    },
    closeBundle() {
      const outDir = path.resolve(import.meta.dirname, 'dist-admin');
      const builtAdminHtml = path.join(outDir, 'admin.html');
      const targetIndexHtml = path.join(outDir, 'index.html');
      if (fs.existsSync(builtAdminHtml)) {
        fs.renameSync(builtAdminHtml, targetIndexHtml);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), adminEntryPlugin()],
  server: {
    host: true,
    port: 5175,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        ws: true,
        timeout: 600000,
        proxyTimeout: 600000,
        headers: {
          'X-Portal-Surface': 'admin',
        },
      },
      '/uploads': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist-admin',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 800,
    reportCompressedSize: true,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, 'admin.html'),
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
