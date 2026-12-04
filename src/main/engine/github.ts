// GitHub via the `gh` CLI, reusing the developer's `gh auth`. Writes only run after the UI
// confirmed them.

import type { Check, GqlNotes, Issue, PrDetail, PrNote, PullRequest, RemoteRepo, WriteOp } from '../../shared/github'
import { toPrNotes, writeOpArgs } from '../../shared/github'
import { exec } from './git'

const ENV = { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }

/** GitHub's own hiccups (gateway errors, timeouts), worth one retry; not auth or 4xx errors. */
export const isTransient = (stderr: string) => /HTTP 5\d\d|Gateway Time-?out|Bad Gateway|Service Unavailable|timed out|i\/o timeout|connection reset/i.test(stderr)

async function gh(args: string[], retries = 1): Promise<string> {
  const r = await exec('gh', args, process.cwd(), ENV).catch((e: Error) => {
    throw new Error(`GitHub CLI not available (${e.message})`)
  })
  if (r.code === 0) return r.stdout
  if (retries > 0 && isTransient(r.stderr)) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return gh(args, retries - 1)
  }
  throw new Error(`gh ${args[0]} ${args[1] ?? ''}: ${r.stderr.trim()}`)
}

const ISSUE_FIELDS = 'number,title,body,state,url,author,labels,assignees,updatedAt,createdAt'
// Without statusCheckRollup: asking for checks on 100 PRs at once makes GitHub time out (HTTP 504
// after ~11 s on a busy repository). Checks come from listChecks, 25 PRs per request.
const PR_FIELDS =
  'number,title,body,url,author,labels,headRefName,baseRefName,isDraft,mergeable,reviewDecision,additions,deletions,changedFiles,updatedAt'

const CHECKS_BATCH = 25
const checksQuery = (numbers: number[]) => `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${numbers.map((n) => `p${n}: pullRequest(number: ${n}) { ...F }`).join(' ')} }
}
fragment F on PullRequest { number commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
  ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
  ... on StatusContext { context state targetUrl }
} } } } } } }`
const CHECKS_JQ = '.data.repository[] | select(. != null) | {number, checks: [(.commits.nodes[0].commit.statusCheckRollup.contexts.nodes // [])[] | {name, context, status, conclusion, state, detailsUrl, targetUrl, workflowName: .checkSuite.workflowRun.workflow.name}]}'

/**
 * CI checks on the head commit of the given PRs, 25 per request, requests in parallel. A batch that
 * still fails after a retry leaves its PRs without checks (null) rather than failing the list.
 */
export async function listChecks(repo: string, numbers: number[]): Promise<Map<number, Check[]>> {
  const [owner, name] = repo.split('/')
  const batches = Array.from({ length: Math.ceil(numbers.length / CHECKS_BATCH) }, (_, i) => numbers.slice(i * CHECKS_BATCH, (i + 1) * CHECKS_BATCH))
  const outs = await Promise.allSettled(batches.map((b) => gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${checksQuery(b)}`, '--jq', CHECKS_JQ])))
  const rows = outs.flatMap((o) => (o.status === 'fulfilled' ? o.value.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { number: number; checks: Check[] }) : []))
  return new Map(rows.map((r) => [r.number, r.checks]))
}

export const listIssues = async (repo: string, limit = 200): Promise<Issue[]> =>
  JSON.parse(await gh(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', ISSUE_FIELDS]))

// Left out of the light listing: description, mergeability and diff size are what GitHub spends
// most of the time on (974 open PRs: 39 s and 4 MB in full, 12 s and 0.4 MB light).
const PR_LIGHT_FIELDS = 'number,title,url,author,labels,headRefName,baseRefName,isDraft,reviewDecision,updatedAt'

/** Every open pull request in light form (`partial`), for the ones beyond the detailed listing. */
export async function listLightPrs(repo: string, limit = 1000): Promise<PullRequest[]> {
  const prs = JSON.parse(await gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', PR_LIGHT_FIELDS])) as PullRequest[]
  return prs.map((p) => ({ ...p, body: '', mergeable: 'UNKNOWN', statusCheckRollup: null, additions: 0, deletions: 0, changedFiles: 0, partial: true }))
}

/** How many pull requests `listPrs` returns in full. */
export const PR_FULL_LIMIT = 100

export async function listPrs(repo: string, limit = PR_FULL_LIMIT): Promise<PullRequest[]> {
  const prs = JSON.parse(await gh(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', PR_FIELDS])) as PullRequest[]
  const checks = await listChecks(repo, prs.map((p) => p.number))
  return prs.map((p) => ({ ...p, statusCheckRollup: checks.get(p.number) ?? null }))
}

const MERGED_QUERY = `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequests(states: MERGED, first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number title mergedAt mergedBy { login } } }
  }
}`
const MERGED_JQ = '.data | .viewer.login as $me | [.repository.pullRequests.nodes[] | select(.mergedBy.login == $me) | {number, title, mergedAt}]'

/**
 * Pull requests this GitHub account merged in `repo` since `sinceMs`. Agents merge with the
 * developer's own `gh` login. Read from the repository, not from search, so a merge shows at once.
 */
export async function listMerged(repo: string, sinceMs: number): Promise<{ number: number; title: string }[]> {
  const [owner, name] = repo.split('/')
  const out = await gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${MERGED_QUERY}`, '--jq', MERGED_JQ])
  return (JSON.parse(out) as { number: number; title: string; mergedAt: string }[]).filter((p) => Date.parse(p.mergedAt) >= sinceMs)
}

const notesQuery = (numbers: number[]) => `query($owner: String!, $name: String!) {
  viewer { login }
  repository(owner: $owner, name: $name) { ${numbers.map((n) => `p${n}: pullRequest(number: ${n}) { ...F }`).join(' ')} }
}
fragment F on PullRequest { number
  comments(last: 20) { nodes { author { login __typename } body url createdAt } }
  reviews(last: 20) { nodes { author { login } state body url submittedAt comments(first: 1) { nodes { path body } } } }
}`

/**
 * The recent comments and reviews on the given pull requests, for PR Watch: one request.
 * shortcut: no batching like `listChecks`; fine for the few PRs whose `updatedAt` moved, batch if one repo watches dozens.
 */
export async function prNotes(repo: string, numbers: number[]): Promise<Map<number, PrNote[]>> {
  const [owner, name] = repo.split('/')
  const out = JSON.parse(await gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${notesQuery(numbers)}`])) as {
    data: { viewer: { login: string }; repository: Record<string, (GqlNotes & { number: number }) | null> }
  }
  const me = out.data.viewer.login
  return new Map(Object.values(out.data.repository).flatMap((p) => (p ? [[p.number, toPrNotes(p, me)] as const] : [])))
}

export const prDetail = async (repo: string, n: number): Promise<PrDetail> =>
  JSON.parse(await gh(['pr', 'view', String(n), '--repo', repo, '--json', 'body,mergeable,additions,deletions,changedFiles,files,reviews,closingIssuesReferences,mergeStateStatus,statusCheckRollup']))

/** What a pull request changes, as GitHub's unified diff. */
export const prDiff = (repo: string, n: number) => gh(['pr', 'diff', String(n), '--repo', repo])

/** Every repository the account can reach (own, collaborator, organization), most recently pushed first. */
export async function listRepos(): Promise<RemoteRepo[]> {
  const out = await gh(['api', 'user/repos?per_page=100&sort=pushed', '--paginate', '--jq', '.[] | {slug: .full_name, description, isPrivate: .private, pushedAt: .pushed_at, archived}'])
  return out.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as RemoteRepo)
}

/** `gh repo clone`, so private repositories work with the developer's existing sign-in. */
export const clone = (slug: string, dest: string, cwd: string) => exec('gh', ['repo', 'clone', slug, dest], cwd, ENV)

/** A private repository under the signed-in account for the checkout at `dir`, set as its `origin` and pushed. */
export const createRepo = (name: string, dir: string) => exec('gh', ['repo', 'create', name, '--private', '--source', dir, '--remote', 'origin', '--push'], dir, ENV)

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
