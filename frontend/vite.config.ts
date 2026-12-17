import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The viewer is lazy-loaded. Pre-bundle React-PDF with the app's React runtime
  // so Vite does not discover it later and create a second optimized React copy.
  optimizeDeps: { include: ['react-pdf'] },
  server: { host: '0.0.0.0', port: 5173 },
})
