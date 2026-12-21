/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Interface of AUTEVICO Mediaverse Feeds. The Tauri shell (src-tauri/) bundles the
// result from dist/ into the app; `npm run dev` serves it with hot reload.
export default defineConfig({
  plugins: [react()],
  // Development server used by `npm run dev` / `tauri dev`. For Android and
  // iOS devices the Tauri CLI sets TAURI_DEV_HOST to this computer's network
  // address so the phone can reach it.
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: process.env.TAURI_DEV_HOST || false,
    hmr: process.env.TAURI_DEV_HOST ? { protocol: 'ws', host: process.env.TAURI_DEV_HOST, port: 5174 } : undefined,
    // Rebuilding the Rust shell must not trigger a reload of the interface.
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    // Chromium-based web views (Windows WebView2, Android) and WebKit (macOS,
    // iOS/iPadOS, Linux WebKitGTK).
    target: ['chrome140', 'safari18'],
    chunkSizeWarningLimit: 1200,
    sourcemap: false,
    rollupOptions: {
      output: {
        // Bundle the large libraries separately (better caching, faster start)
        manualChunks(id: string) {
          if (id.includes('node_modules/@atproto')) return 'atproto';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
          if (id.includes('node_modules/@tanstack') || id.includes('node_modules/zustand') || id.includes('node_modules/dompurify')) return 'vendor';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
});
