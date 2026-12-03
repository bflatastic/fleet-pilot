// git CLI wrapper. Mutating operations push every command they run into `log` for the audit
// trail. Nothing here force-removes, resets or checks out over existing work.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import type { Changes, ChangeScope, RepoInfo, Worktree } from '../../shared/api'

export interface GitRun {
  args: string[]
  cwd: string
  code: number | null
  stdout: string
  stderr: string
}

export const commandLine = (r: GitRun) => `git ${r.args.join(' ')}`
export const runOutput = (r: GitRun) => [r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n')

/** Runs a command; resolves with its result. Rejects only if it can't be started. */
export function exec(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      const code = err && 'code' in err && typeof err.code === 'number' ? err.code : err ? null : 0
      if (err && typeof (err as NodeJS.ErrnoException).code === 'string') return reject(new Error(`${cmd}: ${err.message}`))
      resolve({ args, cwd, code, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

export const run = (cwd: string, args: string[]) => exec('git', args, cwd, { GIT_TERMINAL_PROMPT: '0' })

async function read(cwd: string, args: string[]): Promise<string> {
  const r = await run(cwd, args)
  if (r.code !== 0) throw new Error(`${commandLine(r)} failed: ${runOutput(r)}`)
  return r.stdout.trim()
}

async function mutate(cwd: string, args: string[], log: GitRun[]): Promise<GitRun> {
  const r = await run(cwd, args)
  log.push(r)
  if (r.code !== 0) throw new Error(`${commandLine(r)} failed: ${runOutput(r)}`)
  return r
}

export const version = () => read(process.cwd(), ['--version'])

/** `owner/name` from an HTTPS or SSH GitHub remote URL. */
export function parseGithubSlug(url: string): string | null {
  const m = url.trim().match(/^(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  return m && m[1] && m[2] ? `${m[1]}/${m[2]}` : null
}

export function parseWorktrees(porcelain: string): Worktree[] {
  return porcelain
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const wt: Worktree = { path: '', head: '', branch: null, detached: false, locked: false, prunable: false }
      for (const l of block.split(/\r?\n/)) {
        const [key, ...rest] = l.split(' ')
        const value = rest.join(' ')
        if (key === 'worktree') wt.path = value
        else if (key === 'HEAD') wt.head = value
        else if (key === 'branch') wt.branch = value.replace(/^refs\/heads\//, '')
        else if (key === 'detached') wt.detached = true
        else if (key === 'locked') wt.locked = true
        else if (key === 'prunable') wt.prunable = true
      }
      return wt
    })
    .filter((w) => w.path)
}

export const status = async (cwd: string) => (await read(cwd, ['status', '--porcelain'])).split(/\r?\n/).filter(Boolean)

/** Everything the Repositories page shows. Read-only. */
export async function inspect(p: string): Promise<RepoInfo> {
  const root = await read(p, ['rev-parse', '--show-toplevel']).catch(() => {
    throw new Error('not a git repository')
  })
  const remoteUrl = await read(root, ['remote', 'get-url', 'origin']).catch(() => null)
  const branches = (await read(root, ['branch', '--format=%(refname:short)'])).split(/\r?\n/).filter(Boolean)
  const currentBranch = (await read(root, ['branch', '--show-current']).catch(() => '')) || null
  const head = await read(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).catch(() => '')
  const defaultBranch = head.startsWith('origin/')
    ? head.slice('origin/'.length)
    : (['main', 'master', 'develop'].find((b) => branches.includes(b)) ?? currentBranch ?? 'main')
  return {
    root,
    remoteUrl,
    github: remoteUrl ? parseGithubSlug(remoteUrl) : null,
    defaultBranch,
    currentBranch,
    branches,
    worktrees: parseWorktrees(await read(root, ['worktree', 'list', '--porcelain'])),
    dirtyFiles: (await status(root)).length,
  }
}

/** Branches agents must never work on directly. */
export function isProtected(branch: string, defaultBranch: string): boolean {
  const b = branch.trim().replace(/^refs\/heads\//, '')
  return b === defaultBranch || b === 'main' || b === 'master'
}

export const prRef = (n: number) => `refs/fleet-pilot/pr-${n}`

/** Brings the base for a task branch up to date and returns the ref to branch from. */
export async function prepareBase(repo: string, defaultBranch: string, pr: number | null, log: GitRun[]): Promise<string> {
  if (pr != null) {
    await mutate(repo, ['fetch', 'origin', `+pull/${pr}/head:${prRef(pr)}`], log)
    return prRef(pr)
  }
  const remoteRef = `origin/${defaultBranch}`
  const fetched = await mutate(repo, ['fetch', 'origin', defaultBranch], log).then(() => true, () => false)
  const hasRemote = (await run(repo, ['rev-parse', '--verify', '--quiet', remoteRef])).code === 0
  return fetched || hasRemote ? remoteRef : defaultBranch
}

/** New isolated worktree at `wtPath` on `branch` from `base`; reuses the branch if it exists. */
export async function createWorktree(repo: string, wtPath: string, branch: string, base: string, defaultBranch: string, log: GitRun[]) {
  if (isProtected(branch, defaultBranch)) throw new Error(`refusing to create a worktree on protected branch \`${branch}\``)
  if (fs.existsSync(wtPath)) throw new Error(`worktree path ${wtPath} already exists`)
  fs.mkdirSync(path.dirname(wtPath), { recursive: true })
  const exists = (await run(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code === 0
  // --no-track: a task branch must not push to the base, and tasks starting together would race on .git/config.
  await mutate(repo, exists ? ['worktree', 'add', wtPath, branch] : ['worktree', 'add', '--no-track', '-b', branch, wtPath, base], log)
}

/** A new repository at `dir` with one commit holding `readme`, so task worktrees have something to branch from. */
export async function init(dir: string, readme: string, message: string, log: GitRun[]) {
  fs.mkdirSync(dir, { recursive: true })
  await mutate(dir, ['init', '-b', 'main'], log)
  fs.writeFileSync(path.join(dir, 'README.md'), readme)
  await mutate(dir, ['add', 'README.md'], log)
  await mutate(dir, ['commit', '-m', message], log)
}

/** Without `force`, git refuses when there are uncommitted changes: that is the protection. */
export async function removeWorktree(repo: string, wtPath: string, force: boolean, log: GitRun[]) {
  await mutate(repo, ['worktree', 'remove', ...(force ? ['--force'] : []), wtPath], log)
  await mutate(repo, ['worktree', 'prune'], log)
}

export const samePath = (a: string, b: string) => {
  // Through symlinks too: macOS keeps temporary folders under /private, and git reports that path.
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p)
    } catch {
      return p
    }
  }
  const norm = (p: string) => real(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return norm(a) === norm(b)
}

/** More of a diff than this is not worth sending to a page; the rest is left out and said so. */
export const DIFF_LIMIT = 1_500_000

/**
 * What a checkout changed, as one unified diff: everything since its branch left `base` (`all`), or
 * only what is not committed yet. Files git does not track yet are in it as new files. Reads only.
 */
export async function changes(cwd: string, base: string | null, scope: ChangeScope): Promise<Changes> {
  if ((await run(cwd, ['rev-parse', '--is-inside-work-tree'])).code !== 0) throw new Error('This folder is not a git repository')
  let since = 'HEAD'
  let against = 'the last commit'
  if (scope === 'all' && base) {
    // Where the branch left the default branch: what the remote has, or the local one without a remote.
    for (const ref of [`origin/${base}`, base]) {
      const fork = await run(cwd, ['merge-base', 'HEAD', ref])
      if (fork.code !== 0) continue
      since = fork.stdout.trim()
      against = base
      break
    }
  }
  const quiet = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff']
  const tracked = await run(cwd, [...quiet, '-M', since, '--'])
  if (tracked.code !== 0) throw new Error(`${commandLine(tracked)} failed: ${runOutput(tracked)}`)
  let diff = tracked.stdout
  const untracked = (await read(cwd, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean)
  for (const file of untracked) {
    if (diff.length > DIFF_LIMIT) break
    // Exits with 1 when the two differ, which a new file always does.
    diff += (await run(cwd, [...quiet, '--no-index', '--', '/dev/null', file])).stdout
  }
  return { against, diff: diff.slice(0, DIFF_LIMIT), truncated: diff.length > DIFF_LIMIT }
}

/** Folders that build tools and package managers fill, and fill again when asked. */
const BUILD_DIRS = new Set(['target', 'node_modules', 'dist', 'build', 'out', '.next', '.turbo'])

/**
 * The build output in a checkout, as absolute paths: folders with one of those names that git
 * ignores. A folder of that name that is committed, and every other ignored file (`.env`), is not in it.
 */
export async function buildOutput(cwd: string): Promise<string[]> {
  const ignored = (await read(cwd, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0')
  return ignored.filter((p) => p.endsWith('/') && BUILD_DIRS.has(path.basename(p))).map((p) => path.resolve(cwd, p))
}
