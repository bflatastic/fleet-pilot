import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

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

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    define: { __BUILD__: JSON.stringify(build) },
    plugins: [react(), tailwindcss()],
  },
})
