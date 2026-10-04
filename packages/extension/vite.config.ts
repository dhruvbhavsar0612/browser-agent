import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import { createManifest } from './manifest.config'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_')
  const manifest = createManifest({
    googleOAuthClientId: env.VITE_GOOGLE_OAUTH_CLIENT_ID,
    extensionPublicKey: env.VITE_EXTENSION_PUBLIC_KEY,
  })
  return {
    plugins: [react(), crx({ manifest })],
    build: {
      // Service workers have no `document`; Vite's modulepreload polyfill must stay off.
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: {
          offscreen: 'src/offscreen/offscreen.html',
          settings: 'src/settings/index.html',
        },
        preserveEntrySignatures: 'exports-only',
      },
    },
    server: {
      cors: {
        origin: [/chrome-extension:\/\//],
      },
    },
  }
})
