import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "path";

export default defineConfig({
  plugins: [react(), tailwind()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "react": path.resolve(__dirname, "./node_modules/react"),
      "react-dom": path.resolve(__dirname, "./node_modules/react-dom"),
      "react-router-dom": path.resolve(__dirname, "./node_modules/react-router-dom"),
      "@mui/material": path.resolve(__dirname, "./node_modules/@mui/material"),
      "@mui/icons-material": path.resolve(__dirname, "./node_modules/@mui/icons-material"),
      "dayjs": path.resolve(__dirname, "./node_modules/dayjs"),
      "axios": path.resolve(__dirname, "./node_modules/axios"),
      "recharts": path.resolve(__dirname, "./node_modules/recharts"),
    },
    // Allow importing .tsx / .ts files from trailytics_ratings without extension
    extensions: ['.mjs', '.js', '.ts', '.tsx', '.jsx', '.json'],
  },
  // Tell esbuild (used by Vite under the hood) to handle TSX in .ts/.tsx files
  // imported from outside the project root (i.e. trailytics_ratings/src)
  esbuild: {
    loader: 'tsx',
    include: [
      /src\/.*\.[jt]sx?$/,
      /trailytics_ratings\/src\/.*\.[jt]sx?$/,
      /trailytics_content_analysis\/frontend\/src\/.*\.[jt]sx?$/,
      /ds_tester\/frontend\/.*\.[jt]sx?$/,
    ],
    exclude: [],
  },
  optimizeDeps: {
    include: [
      "react",
      "react-dom",
      "react-router-dom",
      "@mui/material",
      "@mui/icons-material",
      "@mui/x-date-pickers",
      "@mui/x-date-pickers/DatePicker",
      "@mui/x-date-pickers/TimePicker",
      "@mui/x-date-pickers/AdapterDayjs",
      "@emotion/react",
      "@emotion/styled",
      "dayjs",
      "axios",
      "lucide-react",
    ],
  },
  // Allow importing from the sibling trailytics_ratings directory
  server: {
    port: 9500,
    host: true,
    fs: {
      // Allow serving files from the workspace root (needed for trailytics_ratings imports)
      allow: ['..'],
    },
    hmr: {
      clientPort: 9500,
    },
    proxy: {
      // ── Specific proxies for ratings backend (port 3001) ──
      // These match the Nginx rules to ensure ratings requests are routed to the ratings backend
      '/api/ratings': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/api/ml': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/api/ml-audit': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/api/automation': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/api/data-lake': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/api/notifications': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      // ── Content analysis backend (port 8000) ──
      '/api/content-dashboard': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // ── Dedicated Report Backend API proxy (port 5001) ──
      '/api/reports/download': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        timeout: 10 * 60 * 1000,
        proxyTimeout: 10 * 60 * 1000,
      },
      '/api/reports/download-pdp-report': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        timeout: 10 * 60 * 1000,
        proxyTimeout: 10 * 60 * 1000,
      },
      '/api/reports/download-promo-violation-report': {
        target: 'http://localhost:5001',
        changeOrigin: true,
        timeout: 10 * 60 * 1000,
        proxyTimeout: 10 * 60 * 1000,
      },
      '/api/reports/studio': {
        target: 'http://localhost:5001',
        changeOrigin: true,
        timeout: 10 * 60 * 1000,
        proxyTimeout: 10 * 60 * 1000,
      },
      // ── Main backend API proxy (catch-all for other /api/*) ──
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        timeout: 10 * 60 * 1000,       // 10 minutes for large report downloads
        proxyTimeout: 10 * 60 * 1000,   // 10 minutes proxy timeout
        bypass(req) {
          // Do not proxy frontend SPA routes (like /api-logs) to the backend
          if (!req.url.startsWith('/api/') && req.url !== '/api') {
            return req.url;
          }
        },
      },
      // Proxy for trailytics_ratings backend API (port 3001)
      // DS frontend calls /ratings-api/... → ratings Express server /api/...
      '/ratings-api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ratings-api/, ''),
      },
      '/socket.io': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        ws: true,
        configure: (proxy) => {
          proxy.on('error', (err) => {
            if (err.code === 'ECONNRESET' || err.code === 'EPIPE' || err.code === 'ECONNABORTED') return;
            console.warn('[vite] ws proxy error:', err.message);
          });
        },
      },
      // ── DS Tester backend (port 8002) ──
      '/ds-tester': {
        target: 'http://localhost:8002',
        changeOrigin: true,
        bypass(req) {
          if (req.headers.accept && req.headers.accept.includes('text/html')) {
            return '/index.html';
          }
          if (req.url === '/ds-tester' || req.url === '/ds-tester/') {
            return '/index.html';
          }
        },
      },
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('echarts') || id.includes('recharts') || id.includes('chart.js') || id.includes('d3-')) {
              return 'vendor-charts';
            }
            if (id.includes('@mui') || id.includes('@emotion')) {
              return 'vendor-mui';
            }
            if (id.includes('lucide-react') || id.includes('react-icons')) {
              return 'vendor-icons';
            }
            if (id.includes('reactflow') || id.includes('maplibre-gl')) {
              return 'vendor-visuals';
            }
            return 'vendor';
          }
        },
      },
    },
  },
});
