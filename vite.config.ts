import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const pkgVersion = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
const gitSha = () => { try { return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return 'dev'; } };

// npm run build       -> Netlify build (dist/) with PWA service worker
// npm run build:demo  -> one self-contained HTML file (dist-demo/index.html) in demo mode
export default defineConfig(({ mode }) => {
  const single = mode === 'singlefile';
  return {
    resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
    plugins: [
      react(),
      ...(single ? [viteSingleFile()] : [VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,   // registered by hand in src/main.tsx so the native (Capacitor) app can skip it
        includeAssets: ['brand/icon-32.png', 'brand/icon-192.png', 'brand/icon-512.png'],
        manifest: {
          name: 'Notevia', short_name: 'Notevia', description: 'One space. Endless learning.',
          theme_color: '#7C6FD1', background_color: '#F8F6FC', display: 'standalone', start_url: '/',
          icons: [{ src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
        },
        workbox: { maximumFileSizeToCacheInBytes: 8 * 1024 * 1024, navigateFallback: '/index.html' },
      })]),
    ],
    build: single
      ? { outDir: 'dist-demo', assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 30000 }
      : { outDir: 'dist', chunkSizeWarningLimit: 3000 },
    define: {
      __APP_VERSION__: JSON.stringify(pkgVersion),
      __BUILD__: JSON.stringify((process.env.VERCEL_GIT_COMMIT_SHA || process.env.COMMIT_REF || gitSha()).slice(0, 7)),
      ...(single ? { 'import.meta.env.VITE_HASH_ROUTER': '"true"', 'import.meta.env.VITE_FORCE_DEMO': '"true"' } : {}),
    },
  };
});
