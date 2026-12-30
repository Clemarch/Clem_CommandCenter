import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import pkg from './package.json' with { type: 'json' }

function gitSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7)
  try {
    return execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    return 'dev'
  }
}

const base = process.env.BASE_PATH ?? '/'

export default defineConfig({
  base,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_SHA__: JSON.stringify(gitSha()),
    __APP_BUILT_AT__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['apple-touch-icon.png', 'favicon.svg'],
      manifest: {
        name: 'Cockpit',
        short_name: 'Cockpit',
        description: 'Tâches, listes, notes et suivis. Hors ligne.',
        lang: 'fr',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f2f2f7',
        theme_color: '#f2f2f7',
        // V0.35 : appui long sur l'icône (Android, ordinateur) ; sur iPhone, raccourci « Note rapide » (voir le guide)
        shortcuts: [
          { name: 'Nouvelle note', short_name: 'Note', url: `${base}?go=note`, icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
          { name: 'Jarvis', short_name: 'Jarvis', url: `${base}?go=jarvis`, icons: [{ src: 'icon-192.png', sizes: '192x192' }] },
        ],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        // V0.23 : notifications de Jarvis (push et clic)
        importScripts: ['push-sw.js'],
        // pdf.js (lecteur de carnets) dépasse 2 Mo : gardé en cache pour lire hors ligne
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  // V0.75 : le banc d'essai tourne dans un fil à part, découpé en modules
  worker: { format: 'es' },
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
  },
})
