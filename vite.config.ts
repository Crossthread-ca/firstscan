import { defineConfig } from 'vitest/config'
import { viteSingleFile } from 'vite-plugin-singlefile'

// Relative asset paths, so the build runs from any folder (a subpath of a site, or a sandboxed frame).
// VITE_SINGLE=1 packs everything, fonts included, into one HTML file that opens straight from disk.
const single = !!process.env.VITE_SINGLE

export default defineConfig({
  base: './',
  plugins: single ? [viteSingleFile({ removeViteModuleLoader: true })] : [],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    assetsInlineLimit: single ? 100_000_000 : 4096,
    outDir: single ? 'dist-single' : 'dist',
  },
  test: { include: ['tests/**/*.test.ts'] },
})
