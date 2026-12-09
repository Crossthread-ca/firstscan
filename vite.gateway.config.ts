import { defineConfig } from 'vite'

// The web interface of the gateway. Relative paths, so it works behind a reverse proxy
// and as a plain page (where it runs as a demo with the plant simulated in the browser).
export default defineConfig({
  root: 'src/gateway/ui',
  base: './',
  build: { target: 'es2022', outDir: '../../../dist-gateway', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
})
