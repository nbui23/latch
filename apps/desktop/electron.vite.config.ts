import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

function stripDevOnlyCSP() {
  return {
    name: 'latch-strip-dev-only-csp',
    apply: 'build' as const,
    transformIndexHtml(html: string): string {
      return html.replace("style-src 'self' 'unsafe-inline'", "style-src 'self'")
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@latch/shared'] })],
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        input: resolve(__dirname, 'src/main/index.ts'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@latch/shared'] })],
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        input: resolve(__dirname, 'src/main/preload.ts'),
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [stripDevOnlyCSP()],
    build: {
      outDir: resolve(__dirname, 'dist/renderer'),
    },
  },
})
