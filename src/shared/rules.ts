// Rule composition (global → repository → workflow) and templating. Pure; used by the engine
// to build session instructions and by the UI for the composition preview.

import type { Id, Repo, Rule, RuleRef, Task } from './model'

export type Vars = Record<string, string>

/** Replaces `{{ name }}`; unknown placeholders stay visible so typos aren't silently dropped. */
export function render(template: string, vars: Vars): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key: string) => (key in vars ? vars[key] : m))
}

const SCOPE_RANK = { global: 0, repo: 1, workflow: 2 } as const

/** Enabled, non-empty rules applying to `repoId` + `workflow`, in composition order. */
export function applicableRules(rules: Rule[], repoId: Id | null, workflow: string | null): Rule[] {
  return rules
    .filter((r) => r.enabled && r.body.trim())
    .filter((r) => r.scope === 'global' || (r.scope === 'repo' && r.repoId != null && r.repoId === repoId) || (r.scope === 'workflow' && r.workflow != null && r.workflow === workflow))
    .sort((a, b) => SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] || a.position - b.position || a.id - b.id)
}

/** Markdown appended to Claude Code's system prompt, plus the rule versions used. */
export function compose(rules: Rule[], vars: Vars): { text: string; used: RuleRef[] } {
  if (!rules.length) return { text: '', used: [] }
  let text =
    '# Fleet Pilot directives\n\nThese directives come from the developer\'s rule set, ordered from general to specific. When two conflict, the more specific one wins.\n'
  let current: string | null = null
  const used: RuleRef[] = []
  for (const r of rules) {
    if (current !== r.scope) {
      current = r.scope
      const heading = r.scope === 'global' ? 'Global rules' : r.scope === 'repo' ? 'Repository rules' : `Workflow: ${r.workflow ?? ''}`
      text += `\n## ${heading}\n`
    }
    text += `\n### ${r.name}\n\n${render(r.body.trim(), vars)}\n`
    used.push({ ruleId: r.id, version: r.version, name: r.name })
  }
  return { text, used }
}

export const VARIABLES: [string, string][] = [
  ['task.id', 'Task number in Fleet Pilot'],
  ['task.title', 'Task title'],
  ['task.source', 'manual, issue or pr'],
  ['task.number', 'GitHub issue / PR number (empty for manual tasks)'],
  ['task.url', 'GitHub URL of the issue / PR'],
  ['workflow', 'Workflow key, e.g. bug-fix'],
  ['repo', 'Repository name'],
  ['repo.path', 'Main checkout path'],
  ['repo.github', 'owner/name on GitHub'],
  ['repo.default_branch', 'Default branch'],
  ['branch', 'Branch the session works on'],
  ['worktree', 'Working directory of the session'],
]

export function templateVars(task: Task | null, repo: Repo | null, branch: string | null, cwd: string, workflow: string | null): Vars {
  return {
    'task.id': task ? String(task.id) : '',
    'task.title': task?.title ?? '',
    'task.source': task?.source ?? '',
    'task.number': task?.sourceNumber != null ? String(task.sourceNumber) : '',
    'task.url': task?.sourceUrl ?? '',
    workflow: workflow ?? '',
    repo: repo?.name ?? '',
    'repo.path': repo?.path ?? '',
    'repo.github': repo?.github ?? '',
    'repo.default_branch': repo?.defaultBranch ?? '',
    branch: branch ?? '',
    worktree: cwd,
  }
}

