import { defineConfig } from 'vitest/config'

// Separate from vite.config.ts so tests run in plain Node, without the Cloudflare plugin.
export default defineConfig({
  resolve: {
    // this module only exists inside the Workers runtime
    alias: { 'cloudflare:workers': new URL('./test/cloudflare-workers.ts', import.meta.url).pathname },
  },
  test: { include: ['test/**/*.test.ts'] },
})
