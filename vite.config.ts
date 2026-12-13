import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
import { buildDefine } from './build-info.ts';
import { llmsTxt } from './src/core/tools.ts';

// Static, client-side only. `base: './'` keeps every URL relative, so the same build works
// on GitHub Pages under /<repo>/, on a custom domain, or opened from any static host.
export default defineConfig({
  base: './',
  define: buildDefine(),
  plugins: [
    preact(),
    {
      // plain-text overview for AI agents, from the same tool list as the app
      name: 'llms-txt',
      generateBundle() { this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llmsTxt() }); },
    },
    {
      // the GPL asks for a copy of the licence with the program; the About page links to it
      name: 'licence-text',
      generateBundle() { this.emitFile({ type: 'asset', fileName: 'LICENSE.txt', source: readFileSync(new URL('./LICENSE', import.meta.url), 'utf8') }); },
      configureServer(server) {
        server.middlewares.use('/LICENSE.txt', (_req, res) => { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end(readFileSync(new URL('./LICENSE', import.meta.url))); });
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: '3D Toolset',
        short_name: '3D Toolset',
        description: 'Tools for 3D modelling and 3D printing. Everything runs on your device.',
        theme_color: '#0E1013',
        background_color: '#0E1013',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        // the app shell, the mesh kernel and the Home card previews are cached up front; the
        // 23 MB STEP export kernel, the 7.6 MB STEP/IGES import kernel, the 7.9 MB DWG reader
        // and the 1.6 MB PDF reader (pdf.js) are cached the first time someone needs them
        globPatterns: ['**/*.{js,css,html,svg,png,webp,wasm,webmanifest,woff2,txt}'],
        globIgnores: ['**/replicad_single*.wasm', '**/occt-import-js*.wasm', '**/libredwg-web*.wasm', '**/assets/pdf-*.js', '**/assets/pdf.worker-*.js'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        runtimeCaching: [{
          urlPattern: /replicad_single.*\.wasm$/,
          handler: 'CacheFirst',
          options: { cacheName: 'step-kernel', expiration: { maxEntries: 2 } },
        }, {
          urlPattern: /occt-import-js.*\.wasm$/,
          handler: 'CacheFirst',
          options: { cacheName: 'cad-import-kernel', expiration: { maxEntries: 2 } },
        }, {
          urlPattern: /libredwg-web.*\.wasm$/,
          handler: 'CacheFirst',
          options: { cacheName: 'dwg-reader', expiration: { maxEntries: 2 } },
        }, {
          urlPattern: /\/assets\/pdf(\.worker)?-[\w-]+\.js$/,
          handler: 'CacheFirst',
          options: { cacheName: 'pdf-reader', expiration: { maxEntries: 4 } },
        }],
      },
    }),
  ],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
