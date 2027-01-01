import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const server = process.env.WAYPOINT_SERVER_URL ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // The page asks before it switches to a new version (UpdateNotice.tsx).
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        id: '/',
        name: 'Waypoint',
        short_name: 'Waypoint',
        description: 'Plan trips together, online or offline.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // MapLibre too, so that the pins are there offline. Map tiles stay out (ADR 0032).
        globPatterns: ['**/*.{js,css,html,woff2,svg,png}'],
        // Only for measuring, so nobody needs it offline.
        globIgnores: ['benchmark.html', 'assets/benchmark-*'],
        navigateFallbackDenylist: [/^\/api\//, /^\/benchmark\.html$/],
        // Also the page that installed it, so that a later version always waits to be asked for.
        clientsClaim: true,
      },
    }),
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('src', import.meta.url)) } },
  input: ['index.html', 'benchmark.html'],
  envPrefix: ['VITE_', 'WAYPOINT_MAP_'],
  // The preview server uses this too.
  server: { proxy: { '/api': { target: server, ws: true } } },
})
