// GitHub data as returned by `gh ... --json` (camelCase fields), plus pure helpers.

export interface Login {
  login: string
}
export interface Label {
  name: string
  color: string
}

/** A repository the signed-in GitHub account can reach: its own, a collaborator's, or an org's. */
export interface RemoteRepo {
  /** `owner/name` */
  slug: string
  description: string | null
  isPrivate: boolean
  pushedAt: string | null
  archived: boolean
}

/** `owner/name` from what someone typed or pasted: a slug, or an HTTPS / SSH GitHub URL. */
export function parseRepoSlug(text: string): string | null {
  const m = text.trim().match(/^(?:(?:https?:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)?([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9_][\w.-]*?)(?:\.git)?\/?$/)
  return m ? `${m[1]}/${m[2]}` : null
}

export interface Issue {
  number: number
  title: string
  body: string
  state: string
  url: string
  author: Login | null
  labels: Label[]
  assignees: Login[]
  updatedAt: string
  createdAt: string
}

/** A CI check: GitHub Actions `CheckRun` or commit `StatusContext`. */
export interface Check {
  name?: string | null
  context?: string | null
  workflowName?: string | null
  status?: string | null
  conclusion?: string | null
  state?: string | null
  detailsUrl?: string | null
  targetUrl?: string | null
}

export interface PullRequest {
  number: number
  title: string
  body: string
  url: string
  author: Login | null
  labels: Label[]
  headRefName: string
  baseRefName: string
  isDraft: boolean
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string
  reviewDecision: string | null
  statusCheckRollup: Check[] | null
  additions: number
  deletions: number
  changedFiles: number
  updatedAt: string
  /**
   * Listed in light form: no description, mergeability, checks or diff size yet. Only the most
   * recent pull requests are listed in full; opening one of the others loads the rest.
   */
  partial?: boolean
}

/** The detailed pull requests first, then the light ones that are not among them. */
export const mergePrs = (full: PullRequest[], light: PullRequest[]): PullRequest[] => {
  const have = new Set(full.map((p) => p.number))
  return [...full, ...light.filter((p) => !have.has(p.number))]
}

/** Loaded when a pull request is opened. The first five fields complete a `partial` list entry. */
export interface PrDetail {
  body: string
  mergeable: string
  additions: number
  deletions: number
  changedFiles: number
  files: { path: string; additions: number; deletions: number }[]
  reviews: { author: Login | null; state: string; submittedAt: string | null; body: string }[]
  closingIssuesReferences: { number: number; title?: string | null; url?: string | null }[]
  mergeStateStatus: string
  statusCheckRollup: Check[] | null
}

export type CheckState = 'passed' | 'failed' | 'pending'

export function checkState(c: Check): CheckState {
  const v = (c.conclusion || c.state || '').toUpperCase()
  if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v)) return 'passed'
  if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(v)) return 'failed'
  return 'pending'
}

export function checkLabel(c: Check): string {
  const name = c.name || c.context || 'check'
  return c.workflowName && c.workflowName !== name ? `${c.workflowName} / ${name}` : name
}

export const checkUrl = (c: Check) => c.detailsUrl || c.targetUrl || null

export interface CheckSummary {
  passed: number
  failed: number
  pending: number
}

export function summarizeChecks(checks: Check[] | null | undefined): CheckSummary {
  const s = { passed: 0, failed: 0, pending: 0 }
  for (const c of checks ?? []) s[checkState(c)]++
  return s
}

export const hasConflicts = (pr: PullRequest) => pr.mergeable?.toUpperCase() === 'CONFLICTING'

/** A comment or review on a pull request: what PR Watch tells the agent about. */
export interface PrNote {
  author: string
  /** A review's state (`CHANGES_REQUESTED`, `COMMENTED`); null for a comment. */
  review: string | null
  body: string
  url: string
  at: string
}

type GqlAuthor = { login: string; __typename?: string } | null
/** A pull request's `comments` and `reviews` as GraphQL returns them (see `prNotes` in engine/github.ts). */
export interface GqlNotes {
  comments: { nodes: { author: GqlAuthor; body: string; url: string; createdAt: string }[] }
  reviews: { nodes: { author: GqlAuthor; state: string; body: string; url: string; submittedAt: string | null; comments: { nodes: { path: string; body: string }[] } }[] }
}

/**
 * The comments and reviews worth waking an agent for. Left out: `me`, as agents write with the
 * developer's own GitHub account; bots' comments (deploy previews, coverage), though bots' reviews
 * stay; and approvals, which ask for nothing. A review without a summary shows its first line comment.
 */
export function toPrNotes(pr: GqlNotes, me: string): PrNote[] {
  const by = (a: GqlAuthor) => !!a && a.login !== me
  return [
    ...pr.comments.nodes.filter((c) => by(c.author) && c.author!.__typename !== 'Bot').map((c) => ({ author: c.author!.login, review: null, body: c.body, url: c.url, at: c.createdAt })),
    ...pr.reviews.nodes
      .filter((r) => by(r.author) && r.submittedAt && !['APPROVED', 'DISMISSED', 'PENDING'].includes(r.state))
      .map((r) => {
        const first = r.comments.nodes[0]
        return { author: r.author!.login, review: r.state, body: r.body.trim() || (first ? `${first.path}: ${first.body}` : ''), url: r.url, at: r.submittedAt! }
      })
      // A "commented" review with nothing in it asks for nothing either.
      .filter((r) => r.body || r.review === 'CHANGES_REQUESTED'),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

export type MergeMethod = 'squash' | 'merge' | 'rebase'
export const MERGE_METHOD_LABEL: Record<MergeMethod, string> = {
  squash: 'Squash and merge',
  merge: 'Merge commit',
  rebase: 'Rebase and merge',
}

/** A GitHub write. Only sent after the developer confirmed it in the UI. */
export type WriteOp =
  | { kind: 'merge'; number: number; method: MergeMethod; deleteBranch: boolean }
  | { kind: 'approve'; number: number; body: string }
  | { kind: 'closePr'; number: number; comment: string }
  | { kind: 'closeIssue'; number: number; comment: string }
  | { kind: 'comment'; number: number; isPr: boolean; body: string }

export function writeOpArgs(op: WriteOp, repo: string): string[] {
  const n = String(op.number)
  let a: string[]
  switch (op.kind) {
    case 'merge':
      a = ['pr', 'merge', n, `--${op.method}`, ...(op.deleteBranch ? ['--delete-branch'] : [])]
      break
    case 'approve':
      a = ['pr', 'review', n, '--approve', ...(op.body.trim() ? ['--body', op.body] : [])]
      break
    case 'closePr':
    case 'closeIssue':
      a = [op.kind === 'closePr' ? 'pr' : 'issue', 'close', n, ...(op.comment.trim() ? ['--comment', op.comment] : [])]
      break
    case 'comment':
      a = [op.isPr ? 'pr' : 'issue', 'comment', n, '--body', op.body]
      break
  }
  return [...a, '--repo', repo]
}

export function describeWriteOp(op: WriteOp): string {
  switch (op.kind) {
    case 'merge':
      return `${MERGE_METHOD_LABEL[op.method]} PR #${op.number}`
    case 'approve':
      return `Approve PR #${op.number}`
    case 'closePr':
      return `Close PR #${op.number}`
    case 'closeIssue':
      return `Close issue #${op.number}`
    case 'comment':
      return `Comment on ${op.isPr ? 'PR' : 'issue'} #${op.number}`
  }
}
