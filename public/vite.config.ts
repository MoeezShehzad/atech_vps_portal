import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// In dev mode, mirror production Nginx isolation:
// block /api/admin/* and /api/support/* on the customer portal port (5174).
function blockInternalApisOnCustomerDev(): Plugin {
  return {
    name: 'block-internal-apis-on-customer-dev',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url && /^\/api\/(admin|support)(\/|\?|$)/.test(req.url)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: 'Not Found' }));
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), blockInternalApisOnCustomerDev()],
  server: {
    host: true,
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
        ws: true,
        timeout: 600000,
        proxyTimeout: 600000,
        headers: {
          'X-Portal-Surface': 'customer',
        },
      },
      '/uploads': {
        target: 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 600,
    reportCompressedSize: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('@xterm')) return 'vendor-xterm';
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
