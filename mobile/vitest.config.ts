import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  // as in the native bundle (native/build.mjs): the shared modules, without React
  resolve: { alias: { '@frontend': here('../frontend/src'), react: here('native/react.ts') } },
  server: { fs: { allow: ['..'] } },
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000 },
})
