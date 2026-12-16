import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import ocrAssets from './src/ocr/viteAssets.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), ocrAssets()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
