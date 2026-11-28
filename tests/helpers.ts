import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** A throwaway git repository with one commit on `main`. */
export function tempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-repo-'))
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' })
  g('init', '-q', '-b', 'main')
  g('config', 'user.email', 't@example.com')
  g('config', 'user.name', 'T')
  g('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi')
  g('add', '.')
  g('commit', '-q', '-m', 'init')
  return dir
}

