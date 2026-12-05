// The engine and its HTTP server (src/main/server.ts) as one file for Node, out/main/server.js. The
// desktop app runs it as its sidecar; `npm run server` runs it on its own. node-pty stays outside:
// a native module, shipped beside it (scripts/sidecar.mjs).

import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    ssr: 'src/main/server.ts',
    outDir: 'out/main',
    emptyOutDir: true,
    target: 'node22',
  },
})
