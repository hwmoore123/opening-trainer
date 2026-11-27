import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
// Served from https://<user>.github.io/opening-trainer/ on GitHub Pages.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/opening-trainer/' : '/',
  plugins: [react()],
}))
