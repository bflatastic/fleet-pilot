// GitHub via the `gh` CLI, reusing the developer's `gh auth`. Writes only run after the UI
// confirmed them.

import type { Issue, PrDetail, PullRequest, RemoteRepo, WriteOp } from '../../shared/github'
import { writeOpArgs } from '../../shared/github'
import { exec } from './git'

const ENV = { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }

async function gh(args: string[]): Promise<string> {
  const r = await exec('gh', args, process.cwd(), ENV).catch((e: Error) => {
    throw new Error(`GitHub CLI not available (${e.message})`)
  })
  if (r.code !== 0) throw new Error(`gh ${args[0]} ${args[1] ?? ''}: ${r.stderr.trim()}`)
  return r.stdout
}

const ISSUE_FIELDS = 'number,title,body,state,url,author,labels,assignees,updatedAt,createdAt'
const PR_FIELDS =
  'number,title,body,url,author,labels,headRefName,baseRefName,isDraft,mergeable,reviewDecision,statusCheckRollup,additions,deletions,changedFiles,updatedAt'

export const listIssues = async (repo: string, limit = 200): Promise<Issue[]> =>
  JSON.parse(await gh(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', ISSUE_FIELDS]))

export const listPrs = async (repo: string, limit = 100): Promise<PullRequest[]> =>
  JSON.parse(await gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', PR_FIELDS]))

export const prDetail = async (repo: string, n: number): Promise<PrDetail> =>
  JSON.parse(await gh(['pr', 'view', String(n), '--repo', repo, '--json', 'files,reviews,closingIssuesReferences,mergeStateStatus,statusCheckRollup']))

/** Every repository the account can reach (own, collaborator, organization), most recently pushed first. */
export async function listRepos(): Promise<RemoteRepo[]> {
  const out = await gh(['api', 'user/repos?per_page=100&sort=pushed', '--paginate', '--jq', '.[] | {slug: .full_name, description, isPrivate: .private, pushedAt: .pushed_at, archived}'])
  return out.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as RemoteRepo)
}

/** `gh repo clone`, so private repositories work with the developer's existing sign-in. */
export const clone = (slug: string, dest: string, cwd: string) => exec('gh', ['repo', 'clone', slug, dest], cwd, ENV)

export const execute = async (repo: string, op: WriteOp) => (await gh(writeOpArgs(op, repo))).trim()

export async function authStatus(): Promise<{ ok: boolean; detail: string }> {
  try {
    const r = await exec('gh', ['auth', 'status'], process.cwd(), ENV)
    const text = `${r.stdout}\n${r.stderr}`
    if (r.code !== 0) return { ok: false, detail: r.stderr.trim() || 'Not signed in' }
    const line = text.split(/\r?\n/).find((l) => l.includes('Logged in')) ?? 'Authenticated'
    return { ok: true, detail: line.replace(/^[\s✓]+/, '').trim() }
  } catch (e) {
    return { ok: false, detail: `GitHub CLI not found (${(e as Error).message})` }
  }
}
