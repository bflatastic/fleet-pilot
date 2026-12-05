// The page: the desktop window (src-tauri) and phones load it from the engine's server
// (src/main/server.ts). The engine itself is built by vite.server.config.ts.

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

const git = (args: string) => {
  try {
    return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return ''
  }
}

// Which build is running, shown in Settings. `+` marks a build made with uncommitted changes.
const build = {
  version: (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version,
  commit: git('rev-parse --short HEAD') + (git('status --porcelain') ? '+' : ''),
  date: new Date().toISOString(),
}

// `npm run dev`: the window loads this dev server, which passes the API on to the engine. The Host
// stays this page's, which the engine's same-origin check compares a request's Origin with.
const engine = { target: `http://127.0.0.1:${Number(process.env.FLEET_PILOT_PORT) || 4747}`, changeOrigin: false }

export default defineConfig({
  root: 'src/renderer',
  base: './',
  define: { __BUILD__: JSON.stringify(build) },
  plugins: [react(), tailwindcss()],
  build: { outDir: '../../out/renderer', emptyOutDir: true },
  server: { port: 5173, strictPort: true, proxy: { '/api': engine, '/events': engine, '/attachments': engine } },
})
