import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vitest'

import { buildArgs, killTree, LIMIT_TEXT, OWN_GROUP, parseLine, resolveProgram, summarizeTool, withAnswers, allow, deny } from '../src/main/engine/claude'
import * as acp from '../src/main/engine/acp'
import { shell, toolResult, toolUse } from '../src/main/engine/codex'
import { gitGuard, guardRules, guardVerdict } from '../src/main/engine/engine'
import * as git from '../src/main/engine/git'
import { parsePs, treeStat, type ProcInfo } from '../src/main/engine/monitor'
import { keyFile } from '../src/main/secret'
import { Store } from '../src/main/engine/store'
import { allowPrefixes, commandParts, isCritical, isRulePrefix, looksLikeCommand } from '../src/shared/commands'
import { mergePrs, parseRepoSlug, type PullRequest } from '../src/shared/github'
import { fileLabel, fileMark, imageMark, imageMime, isAttachment, splitImages, storedFileName, withAttachments, withFilePaths, withImages, withoutImages } from '../src/shared/attachments'
import { parseDiff, reviewMessage } from '../src/shared/diff'
import { parseInline, parseMarkdown } from '../src/shared/markdown'
import { interrupts, isLimited, isTaskBranch, planLabel, taskBranch, usageLevel, usageWindows } from '../src/shared/model'
import type { Repo, Session } from '../src/shared/model'
import { closeOnePane, openInNewPane, sessionGroups, sessionPanes, showInPane, stepSession } from '../src/shared/panes'
import { spend } from '../src/renderer/src/lib/format'
import { isTransient } from '../src/main/engine/github'
import { tempRepo } from './helpers'

describe('claude protocol', () => {
  it('parses init, assistant, tool results and results', () => {
    expect(parseLine('{"type":"system","subtype":"init","session_id":"abc","model":"m"}')).toEqual({ kind: 'init', sessionId: 'abc', model: 'm' })
    const a = parseLine('{"type":"assistant","message":{"content":[{"type":"text","text":"hi"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}]},"parent_tool_use_id":null}')
    expect(a).toMatchObject({ kind: 'assistant', subagent: false, blocks: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'Bash' }] })
    const u = parseLine('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":[{"type":"text","text":"bad"},{"type":"image"}]}]}}')
    expect(u).toEqual({ kind: 'tool_results', results: [{ toolUseId: 't2', content: 'bad\n[image]', isError: true }] })
    const r = parseLine('{"type":"result","subtype":"success","is_error":false,"num_turns":3,"result":"done","total_cost_usd":0.0122,"usage":{"input_tokens":6,"cache_creation_input_tokens":100,"cache_read_input_tokens":50,"output_tokens":603}}')
    expect(r).toMatchObject({ kind: 'result', result: { inputTokens: 156, outputTokens: 603, result: 'done', totalCostUsd: 0.0122 } })
  })
  it('reads usage against the plan from rate limit events', () => {
    // As CLI 2.1.331 sends it: seconds, and a share between 0 and 1.
    const live = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796094000,"rateLimitType":"seven_day","overageStatus":"rejected","isUsingOverage":false,"unifiedWindows":{"seven_day":{"utilization":0.69,"resetsAt":1796094000,"status":"allowed"},"five_hour":{"utilization":0.12,"resetsAt":1795500000,"status":"allowed"}}}}'
    expect(parseLine(live)).toEqual({
      kind: 'usage',
      rejected: false,
      resetsAt: 1796094000000,
      windows: { seven_day: { used: 0.69, resetsAt: 1796094000000, status: 'allowed' }, five_hour: { used: 0.12, resetsAt: 1795500000000, status: 'allowed' } },
    })
    // Older shape: one window, described at the top. A refusal without a figure is a full window.
    expect(parseLine('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","rateLimitType":"five_hour","utilization":0.91,"resetsAt":10}}')).toEqual({ kind: 'usage', rejected: false, resetsAt: 10000, windows: { five_hour: { used: 0.91, resetsAt: 10000, status: 'allowed_warning' } } })
    expect(parseLine('{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"seven_day"}}')).toEqual({ kind: 'usage', rejected: true, resetsAt: null, windows: { seven_day: { used: 1, resetsAt: null, status: 'rejected' } } })
    expect(parseLine('{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}')).toEqual({ kind: 'usage', rejected: false, resetsAt: null, windows: {} })
    // Shown in a fixed order, without windows that have reset; plan names read like Claude's.
    const windows = { seven_day_opus: { used: 0.2, resetsAt: 900, status: 'allowed' }, extra: { used: 0.1, resetsAt: null, status: 'allowed' }, seven_day: { used: 0.69, resetsAt: 900, status: 'allowed' }, five_hour: { used: 0.5, resetsAt: 100, status: 'allowed' } }
    expect(usageWindows({ windows }, 50).map(([, label]) => label)).toEqual(['5-hour session', 'Weekly', 'Weekly, Opus', 'extra'])
    expect(usageWindows({ windows }, 100).map(([name]) => name)).toEqual(['seven_day', 'seven_day_opus', 'extra'])
    expect([planLabel('max', 'max_20x'), planLabel('pro', ''), planLabel('', '')]).toEqual(['Max 20x', 'Pro', null])
    expect([0.5, 0.8, 0.94, 0.95, 1].map(usageLevel)).toEqual([0, 0.8, 0.8, 0.95, 0.95])
    expect([isLimited({ limitedUntil: null }, 5), isLimited({ limitedUntil: 9 }, 5), isLimited({ limitedUntil: 5 }, 5)]).toEqual([false, true, false])
    // What Claude Code says when a limit is used up, as its error reference gives it.
    for (const text of ["You've hit your weekly limit · resets Mon 12:00am", "You've hit your session limit · resets 3:45pm", "You've hit your Opus limit", 'Claude usage limit reached']) expect([text, LIMIT_TEXT.test(text)]).toEqual([text, true])
    expect(LIMIT_TEXT.test('I raised the rate limit in config.ts')).toBe(false)
  })
  it('parses permission requests and answers them', () => {
    const p = parseLine('{"type":"control_request","request_id":"f7","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"question":"Which?"}]}}}')
    expect(p).toMatchObject({ kind: 'permission', request: { requestId: 'f7', toolName: 'AskUserQuestion' } })
    const input = p.kind === 'permission' ? p.request.input : null
    expect(withAnswers(input, [['Which?', 'Red']])).toMatchObject({ answers: { 'Which?': 'Red' }, questions: [{ question: 'Which?' }] })
    expect(JSON.parse(deny('r1', 'no'))).toMatchObject({ type: 'control_response', response: { request_id: 'r1', response: { behavior: 'deny', message: 'no' } } })
    expect(allow('r', { a: 1 })).not.toContain('\n')
    expect(parseLine('{"type":"control_request","request_id":"x","request":{"subtype":"hook_callback"}}')).toEqual({ kind: 'other_control', requestId: 'x', subtype: 'hook_callback' })
    expect(() => parseLine('not json')).toThrow()
    expect(parseLine('{"type":"user","message":{"role":"user","content":"Go"},"isReplay":true}')).toEqual({ kind: 'user_replay' })
  })
  it('builds the CLI command line', () => {
    const a = buildArgs({ program: 'claude', cwd: '.', mode: { new: 'id-1' }, model: 'opus', permissionMode: '  ', maxBudgetUsd: 2.5, lowPriority: true })
    expect(a.join(' ')).toContain('--session-id id-1')
    expect(a.join(' ')).toContain('--permission-prompt-tool stdio')
    expect(a.join(' ')).toContain('--max-budget-usd 2.50')
    expect(a).not.toContain('--permission-mode')
    expect(a).toContain('--replay-user-messages')
    expect(buildArgs({ program: 'claude', cwd: '.', mode: { resume: 'x' }, lowPriority: true }).join(' ')).toContain('--resume x')
    expect(summarizeTool('Bash', { command: 'cargo test\nmore' })).toBe('Bash: cargo test')
  })
  it('generates the git guard from the merge policy', () => {
    const rules = (policy: 'allow' | 'ask' | 'deny') => JSON.parse(gitGuard({ merge: policy })).permissions
    expect([...rules('allow').deny, ...rules('allow').ask]).not.toContain('Bash(gh pr merge:*)')
    expect(rules('ask').ask).toContain('Bash(gh pr merge:*)')
    expect(rules('deny').deny).toContain('PowerShell(gh pr merge:*)')
    expect(rules('allow').deny).toContain('Bash(git push origin main:*)')
    // "Agents merge on their own" needs an allow rule: without one, auto mode's classifier blocks the merge.
    // Read-only commands are allowed under every policy, so a chain like `gh pr merge …; gh pr view …` is covered whole.
    for (const p of ['allow', 'ask', 'deny'] as const) expect(rules(p).allow).toEqual(expect.arrayContaining(['Bash(gh pr view:*)', 'PowerShell(gh pr checks:*)', 'Bash(git fetch:*)']))
    for (const landing of ['Bash(gh pr merge:*)', 'Bash(gh pr close:*)']) {
      expect(rules('allow').allow).toContain(landing)
      for (const p of ['ask', 'deny'] as const) expect(rules(p).allow).not.toContain(landing)
    }
  })
  it('leaves local git operations to Claude Code in auto mode, but still asks before force pushes', () => {
    const rules = (auto: boolean) => JSON.parse(gitGuard({ merge: 'allow', auto })).permissions as Record<string, string[]>
    for (const local of ['Bash(git merge:*)', 'Bash(git reset --hard:*)', 'PowerShell(git rebase:*)']) {
      expect(rules(false).ask).toContain(local)
      expect(rules(true).ask).not.toContain(local)
    }
    for (const push of ['Bash(git push --force:*)', 'Bash(git push * --force*)', 'Bash(git push * :cp/*)']) expect(rules(true).ask).toContain(push)
    expect(rules(true).deny).toEqual(rules(false).deny)
  })
  it('allows task branch pushes and still blocks main, force pushes and deletions', () => {
    const { allow, deny, ask } = JSON.parse(gitGuard({ merge: 'allow', branch: 'cp/2-fix' })).permissions as Record<string, string[]>
    // Claude Code's matching, as verified against the CLI: `*` matches any text including spaces,
    // a trailing `:*` is a prefix match, and deny beats ask beats allow.
    const re = (rule: string) => {
      const body = rule.slice(rule.indexOf('(') + 1, -1)
      const prefix = body.endsWith(':*')
      const glob = (prefix ? body.slice(0, -2) : body).split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
      return new RegExp(`^${glob}${prefix ? '(\\s.*)?' : ''}$`)
    }
    const decide = (cmd: string) => {
      const hit = (rules: string[]) => rules.filter((r) => r.startsWith('Bash(')).some((r) => re(r).test(cmd))
      return hit(deny) ? 'deny' : hit(ask) ? 'ask' : hit(allow) ? 'allow' : 'default'
    }
    for (const cmd of ['git push origin cp/2-fix', 'git push -u origin cp/2-fix', 'git push origin fix/2714:refs/heads/cp/2-pr-reviews', 'git push origin HEAD:cp/2-fix', 'git push origin cp/maintenance'])
      expect([cmd, decide(cmd)]).toEqual([cmd, 'allow'])
    for (const cmd of ['git push origin main', 'git push origin cp/x main', 'git push origin cp/x:main', 'git push origin HEAD:refs/heads/master', 'git push upstream main --force'])
      expect([cmd, decide(cmd)]).toEqual([cmd, 'deny'])
    for (const cmd of ['git push origin cp/x --force', 'git push origin cp/x -f', 'git push origin +cp/x', 'git push origin :cp/x', 'git push origin :refs/heads/cp/x', 'git push origin --delete cp/x', 'git push --force origin cp/x'])
      expect([cmd, decide(cmd)]).toEqual([cmd, 'ask'])
    // Only intended prefix rules may end in `:*`; a glob ending in `:*` would match every push.
    expect([...allow, ...deny, ...ask].filter((r) => r.endsWith(':*)') && r.includes('*', 0) && r.slice(0, -3).includes('*'))).toEqual([])
    // Pushes elsewhere are left to the permission mode (auto mode's own check decides).
    expect(decide('git push origin feature/x')).toBe('default')

    // The everyday chain of a task runs whole: every part is allowed, so the classifier is never asked.
    for (const cmd of ['git add .github/workflows/actions.lock', 'git commit -q -m "ci: refresh"', 'git push -u origin HEAD 2>&1', 'git push origin HEAD', 'git push', 'git push 2>&1', 'gh pr create --fill', 'gh pr comment 7 --body ok', 'gh pr merge 7 --merge'])
      expect([cmd, decide(cmd)]).toEqual([cmd, 'allow'])
    // Still not routine: pushing HEAD somewhere else, onto main, or forcing; and a merge that skips checks.
    expect(decide('git push origin HEAD:main')).toBe('deny')
    expect(decide('git push -u origin HEAD --force')).toBe('ask')
    expect(decide('git push upstream HEAD')).toBe('default')
    expect(decide('gh pr merge 7 --merge --admin')).toBe('ask')
  })
  it('only lets a task branch be pushed as HEAD', () => {
    const allow = (branch: string | null) => (JSON.parse(gitGuard({ merge: 'allow', branch })).permissions.allow as string[]).includes('Bash(git push origin HEAD)')
    expect(allow('cp/6-keep-ci-green')).toBe(true)
    // A session in the developer's own checkout may be on main.
    expect(allow('main')).toBe(false)
    expect(allow(null)).toBe(false)
    expect(allow('bug/12-login-crash')).toBe(true)
    // One of the developer's own branches that happens to share a prefix is not a task's.
    expect(allow('feat/login')).toBe(false)
  })
  it('names task branches for the kind of work, and pushes only the own one without asking', () => {
    expect(taskBranch(12, 'login-crash', 'bug-fix', null)).toBe('bug/12-login-crash')
    expect(taskBranch(3, 'dark-mode', 'feature', null)).toBe('feat/3-dark-mode')
    expect(taskBranch(4, 'readme', 'documentation', null)).toBe('docs/4-readme')
    expect(taskBranch(5, 'bump-deps', 'maintenance', null)).toBe('chore/5-bump-deps')
    expect(taskBranch(6, 'misc', null, null)).toBe('task/6-misc')
    expect(taskBranch(7, 'ignored', 'pr-review', 2714)).toBe('pr/2714-7')
    for (const b of ['bug/12-login-crash', 'feat/3-dark-mode', 'pr/2714-7', 'task/6-misc', 'cp/2-fix', 'cp/pr-9-4']) expect([b, isTaskBranch(b)]).toEqual([b, true])
    for (const b of ['feat/login', 'bug/fix-it', 'main', 'release/1.0']) expect([b, isTaskBranch(b)]).toEqual([b, false])

    const allow = (branch: string) => JSON.parse(gitGuard({ merge: 'allow', branch })).permissions.allow as string[]
    expect(allow('bug/12-login-crash')).toEqual(expect.arrayContaining(['Bash(git push -u origin bug/12-login-crash)', 'Bash(git push origin bug/12-login-crash *)', 'Bash(git push origin *:refs/heads/bug/12-login-crash)']))
    // Another branch with the same prefix is not this session's to push.
    expect(allow('bug/12-login-crash').some((r) => r.includes('bug/13') || r.includes('bug/*'))).toBe(false)
  })
  it('tells auto mode which repositories and steps are expected', () => {
    const guard = (merge: 'allow' | 'ask', auto: boolean) => JSON.parse(gitGuard({ merge, auto, repos: ['acme/editor', 'acme/libs'] })) as { autoMode?: { environment: string[]; allow: string[] } }
    const { environment, allow } = guard('allow', true).autoMode!
    // Claude Code's own rules stay in force; ours are added to them.
    expect(environment[0]).toBe('$defaults')
    expect(allow[0]).toBe('$defaults')
    expect(environment.join(' ')).toContain('github.com/acme/editor, github.com/acme/libs')
    expect(allow.join(' ')).toContain('Merging a pull request the task covers')
    expect(allow.join(' ')).toContain('Never with --admin')
    // A review covers the pull requests the developer linked, wherever they are, and letting their CI run.
    expect(allow.join(' ')).toContain("any the developer's own message links to, whichever repository it is in")
    expect(allow.join(' ')).toContain('Approving the workflow runs of a covered pull request that wait for a maintainer')
    expect(guard('ask', true).autoMode!.allow.join(' ')).toContain('not when the pull request changes files under .github/')
    // Merging is only described as expected when the merge policy allows it; other modes get no block.
    expect(guard('ask', true).autoMode!.allow.join(' ')).not.toContain('Merging a pull request')
    expect(guard('allow', false).autoMode).toBeUndefined()
  })
})

describe('agent client protocol', () => {
  it('reads ACP tool calls and their results', () => {
    // agy runs commands in the platform's shell.
    const sh = process.platform === 'win32' ? 'PowerShell' : 'Bash'
    const run = { toolCallId: 't1', kind: 'execute', title: 'cargo test', rawInput: { CommandLine: 'cargo test', toolSummary: 'Run the tests' } }
    expect(acp.toolUse(run)).toEqual({ type: 'tool_use', id: 't1', name: sh, input: { command: 'cargo test' } })
    // Without raw input the title is the command.
    expect(acp.toolUse({ toolCallId: 't2', kind: 'execute', title: 'git status' })).toEqual({ type: 'tool_use', id: 't2', name: sh, input: { command: 'git status' } })
    // A command that exits with an error is still `completed`; its output starts with when it ran.
    const output = 'Created At: 2026-11-29T22:24:04+07:00\nCompleted At: 2026-11-29T22:24:09+07:00\nCommand exited with code 1.\n\nCommand output:\nboom\n'
    expect(acp.toolResult({ ...run, status: 'completed', rawOutput: { output, exit_code: 1 }, content: [{ type: 'content', content: { type: 'text', text: output } }] })).toEqual({ toolUseId: 't1', content: 'Command exited with code 1.\n\nCommand output:\nboom\n', isError: true })
    // A finished call names Windows paths as /C:/….
    const edit = { toolCallId: 't3', kind: 'edit', title: 'Edit files', status: 'completed', locations: [{ path: 'a.ts' }], content: [{ type: 'diff', path: 'a.ts', oldText: 'x', newText: 'y' }, { type: 'diff', path: '/C:/repo/b.ts', newText: 'z' }] }
    expect(acp.toolUse(edit)).toEqual({ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'a.ts, C:/repo/b.ts' } })
    expect(acp.toolResult(edit)).toEqual({ toolUseId: 't3', content: 'update a.ts\nupdate C:/repo/b.ts', isError: false })
    expect(acp.toolUse({ toolCallId: 't4', kind: 'read', title: 'Read notes.md' })).toEqual({ type: 'tool_use', id: 't4', name: 'Read', input: { file_path: 'Read notes.md' } })
    expect(acp.toolUse({ toolCallId: 't5', title: 'lookup', rawInput: { q: 'x' } })).toEqual({ type: 'tool_use', id: 't5', name: 'lookup', input: { q: 'x' } })
    expect(acp.toolResult({ toolCallId: 't1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'boom' } }] })).toEqual({ toolUseId: 't1', content: 'boom', isError: true })
    expect(acp.toolResult({ toolCallId: 't1', status: 'completed', rawOutput: 'done' })).toEqual({ toolUseId: 't1', content: 'done', isError: false })
  })
})

describe('codex protocol', () => {
  it('reads Codex items as tool calls and their results', () => {
    const edit = { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'update' }, diff: '' }, { path: 'b.ts', kind: { type: 'add' }, diff: '' }] }
    expect(toolUse(edit)).toEqual({ type: 'tool_use', id: 'f1', name: 'Edit', input: { file_path: 'a.ts, b.ts' } })
    expect(toolResult(edit)).toEqual({ toolUseId: 'f1', content: 'update a.ts\nadd b.ts', isError: false })
    expect(toolUse({ type: 'mcpToolCall', id: 'm1', server: 'docs', tool: 'search', arguments: { q: 'x' } })).toEqual({ type: 'tool_use', id: 'm1', name: 'mcp__docs__search', input: { q: 'x' } })
    // A command that ran but exited non-zero failed, whatever its status says.
    expect(toolResult({ type: 'commandExecution', id: 'c1', status: 'completed', aggregatedOutput: 'boom', exitCode: 1 })).toEqual({ toolUseId: 'c1', content: 'boom', isError: true })
    expect(toolResult({ type: 'commandExecution', id: 'c2', status: 'declined', aggregatedOutput: null, exitCode: null })).toEqual({ toolUseId: 'c2', content: 'Declined', isError: true })
    // Messages and plans are not tool calls.
    expect(toolUse({ type: 'agentMessage', id: 'a1', text: 'hi' })).toBeNull()
    expect(toolResult({ type: 'reasoning', id: 'r1' })).toBeNull()
  })
  it('reads the command out of the PowerShell call Codex wraps it in', () => {
    // Both forms as Codex CLI 0.172 printed them: single quotes, and double quotes when the command has a single quote.
    const exe = '"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe"'
    expect(shell(`${exe} -Command 'git commit -m "add note"'`)).toEqual({ name: 'PowerShell', command: 'git commit -m "add note"' })
    expect(shell(`${exe} -Command "Set-Content -LiteralPath note.txt -Value 'hello' -NoNewline"`)).toEqual({ name: 'PowerShell', command: "Set-Content -LiteralPath note.txt -Value 'hello' -NoNewline" })
    expect(shell(`${exe} -Command "git commit -m \\"it's \\$5\\""`).command).toBe(`git commit -m "it's $5"`)
    expect(toolUse({ type: 'commandExecution', id: 'c1', command: `${exe} -Command 'git status'` })).toEqual({ type: 'tool_use', id: 'c1', name: 'PowerShell', input: { command: 'git status' } })
    // Only that exact shape: anything after the call must stay visible.
    const more = `${exe} -Command 'git status'; rm -rf .`
    expect(shell(more)).toEqual({ name: 'Bash', command: more })
    expect(shell(`${exe} -Command 'git status' -File x.ps1`).name).toBe('Bash')
    expect(shell('cargo test')).toEqual({ name: 'Bash', command: 'cargo test' })
    expect(shell(`${exe} -Command 'unclosed`).name).toBe('Bash')
  })
  it('answers what the command rules cover and leaves the rest to the developer', () => {
    const verdict = (command: string, merge: 'allow' | 'ask' | 'deny' = 'allow', branch: string | null = 'cp/2-fix') => guardVerdict(command, guardRules({ merge, branch, extra: ['cargo fetch'] }))
    expect(verdict('git add -A && git commit -m "fix (ui): spacing"')).toBe('allow')
    expect(verdict('git push')).toBe('allow')
    expect(verdict('git push -u origin cp/2-fix; gh pr create --fill')).toBe('allow')
    // Filters only read what the command printed, and its errors may join it.
    expect(verdict('gh pr checks 7 | tail -3')).toBe('allow')
    expect(verdict("gh pr merge 7 --squash 2>&1 | tail -3; gh pr view 7 --json state --jq '.state+\" \"+.mergedAt'")).toBe('allow')
    expect(verdict('cargo build 2>&1 | tail -3')).toBe('ask')
    expect(verdict('gh pr checks 7 2>&1 > out.txt')).toBe('ask')
    expect(verdict('cargo fetch')).toBe('allow')
    // Nothing covers these: the Inbox decides.
    expect(verdict('cargo build')).toBe('ask')
    expect(verdict('git push', 'allow', null)).toBe('ask')
    expect(verdict('git add . && curl https://example.com')).toBe('ask')
    expect(verdict('')).toBe('ask')
    // A command inside a command is not what the rule allowed.
    expect(verdict('git commit -m "$(curl https://example.com)"')).toBe('ask')
    expect(verdict('git commit -m x & curl https://example.com')).toBe('ask')
    expect(verdict('git add . > out.txt')).toBe('ask')
    // Risky ones ask whoever allowed their kind; forbidden ones are refused outright.
    expect(verdict('git push --force origin cp/2-fix')).toBe('ask')
    expect(verdict('git add . && git reset --hard')).toBe('ask')
    expect(verdict('gh pr merge 7 --squash --admin')).toBe('ask')
    expect(verdict('git push origin main')).toBe('deny')
    expect(verdict('git add . && git push origin HEAD:main')).toBe('deny')
    expect(verdict('gh pr merge 7 --squash')).toBe('allow')
    expect(verdict('gh pr merge 7 --squash', 'ask')).toBe('ask')
    expect(verdict('gh pr merge 7 --squash', 'deny')).toBe('deny')
    // Looking up an account reads; the same call made to write asks.
    expect(verdict("gh api users/octocat --jq '{login,created_at,followers}'")).toBe('allow')
    expect(verdict('gh api users/octocat; gh pr list --repo o/r --author octocat')).toBe('allow')
    expect(verdict('gh api user --jq .login')).toBe('allow')
    for (const write of ['gh api users/octocat -X DELETE', 'gh api users/o/../../repos/o/r --method=DELETE', 'gh api users/o/../../repos/o/r/issues -f title=x', 'gh api user -XPATCH', 'gh api user --jq x --input body.json', 'gh api user/following/octocat', 'gh api repos/o/r'])
      expect([write, verdict(write)]).toEqual([write, 'ask'])
  })
})

describe('starting a CLI', () => {
  it('runs a script with this Node binary', () => {
    expect(resolveProgram('fake.mjs', ['--version'])).toEqual({ cmd: process.execPath, args: ['fake.mjs', '--version'], env: { ELECTRON_RUN_AS_NODE: '1' }, shell: false })
  })
  it.runIf(process.platform === 'win32')('runs an npm .cmd shim through the shell, quoting what needs it', () => {
    expect(resolveProgram('C:\\my tools\\codex.cmd', ['app-server', '--tools', '', 'two words'])).toEqual({ cmd: '"C:\\my tools\\codex.cmd" app-server --tools "" "two words"', args: [], env: {}, shell: true })
    // A quote or a percent sign cannot be passed through cmd.exe safely: no shell, as before.
    expect(resolveProgram('codex.cmd', ['say "hi"'])).toEqual({ cmd: 'codex.cmd', args: ['say "hi"'], env: {}, shell: false })
    expect(resolveProgram('C:\\bin\\claude.exe', ['-p'])).toEqual({ cmd: 'C:\\bin\\claude.exe', args: ['-p'], env: {}, shell: false })
  })
})

describe('pull request lists', () => {
  it('keeps the detailed entries and adds only the light ones that are missing', () => {
    const pr = (number: number, partial = false) => ({ number, title: `PR ${number}`, partial }) as PullRequest
    const merged = mergePrs([pr(9), pr(8)], [pr(9, true), pr(8, true), pr(7, true), pr(6, true)])
    expect(merged.map((p) => [p.number, !!p.partial])).toEqual([[9, false], [8, false], [7, true], [6, true]])
    expect(mergePrs([pr(1)], [])).toEqual([pr(1)])
  })
})

describe('toasts', () => {
  it('interrupt for what needs you, not for pull requests changing state', () => {
    expect(interrupts({ kind: 'github', level: 'warning' })).toBe(false)
    expect(interrupts({ kind: 'session', level: 'info' })).toBe(false)
    expect(interrupts({ kind: 'build', level: 'success' })).toBe(false)
    expect(interrupts({ kind: 'build', level: 'error' })).toBe(false)
    for (const [kind, level] of [['github', 'error'], ['github', 'success'], ['question', 'warning'], ['session', 'success'], ['error', 'error']] as const) expect([kind, level, interrupts({ kind, level })]).toEqual([kind, level, true])
  })
})

describe('blocked commands', () => {
  it('splits a command line outside quotes', () => {
    expect(commandParts('gh pr close 9 --comment "a; b && c" 2>&1 | tail -1; git fetch -q origin main && git log -3')).toEqual([
      'gh pr close 9 --comment "a; b && c" 2>&1', 'tail -1', 'git fetch -q origin main', 'git log -3',
    ])
  })
  it('suggests rules for the program and its subcommand, not for whole programs', () => {
    const cmd = 'cd "C:/work tree" && GH_TOKEN=x gh pr close 2129 --repo o/r --comment "done" 2>&1 | tail -1; gh pr view 2129 --json state; git fetch -q origin main && git log --oneline -8'
    // `gh pr view` and `git fetch` are already allowed; `cd` and `tail` are single words.
    expect(allowPrefixes(cmd)).toEqual(['gh pr close', 'git log'])
    expect(allowPrefixes(cmd, ['gh pr close', 'git log'])).toEqual([])
    expect(allowPrefixes('npm run deploy && node scripts/x.js && bash -c "rm -rf ."')).toEqual([])
    expect(allowPrefixes('cargo publish --dry-run')).toEqual(['cargo publish'])
    // A loop is shell syntax, not a program: no rule would let such a command through, so none is offered.
    const loop = 'gh pr merge 4272 --repo o/libs --merge && echo MERGED\nfor p in "a 1" "b 2"; do set -- $p; sha=$(gh pr view $2 --repo o/$1 --json headRefOid --jq .headRefOid); for id in $(gh api "repos/o/$1/actions/runs?head_sha=$sha" --jq \'.workflow_runs[].id\'); do gh api -X POST repos/o/$1/actions/runs/$id/approve >/dev/null && echo "approved $1"; done; done'
    expect(allowPrefixes(loop)).toEqual([])
    // Words like "do" inside quotes are just words, and a value read from a program names no prefix.
    expect(allowPrefixes('gh pr close 9 --comment "merged; do not reopen"')).toEqual(['gh pr close'])
    expect(allowPrefixes('sha=$(gh pr view 9 --json headRefOid) && cargo publish')).toEqual(['cargo publish'])
  })
  it('keeps critical commands for the developer, and lets routine ones run', () => {
    const routine = [
      '$sha = git rev-parse HEAD; gh pr merge 3033 --repo o/r --squash --delete-branch --match-head-commit $sha 2>&1',
      'git push --force-with-lease=feat/x:41e12ce https://github.com/someone/r.git HEAD:feat/x',
      'git -C "C:/w t" push -q origin --delete pr/2971-393',
      'gh run cancel 4672 --repo o/r; gh issue close 2960 --repo o/r --comment "Fixed by #2961"',
      'git reset -q --hard ed19f670 && rm -rf target/debug',
    ]
    for (const c of routine) expect([c, isCritical(c)]).toEqual([c, false])
    const critical = [
      'git push --force origin feat/x', 'git push -f origin HEAD', 'git push origin +feat/x', 'gh pr merge 7 --squash --admin',
      'gh repo delete o/r --yes', 'gh release delete v1', 'gh auth token', 'gh secret set X', 'gh api -X DELETE repos/o/r/git/refs/heads/x',
      'gh api repos/o/r --method=DELETE', 'rm -rf /', 'rm -rf ~', 'rm -rf C:\\', 'rm -rf C:/','rm -rf $HOME',
    ]
    for (const c of critical) expect([c, isCritical(c)]).toEqual([c, true])
  })
  it('tells a command in a message from other code', () => {
    for (const yes of ['npm run create-owner', 'neon neon-auth config email-password update --disable-sign-up --project-id square-sound-44157907', 'git status']) expect([yes, looksLikeCommand(yes)]).toEqual([yes, true])
    for (const no of ['README.md', 'npm', 'const total = 1', 'import x from y', 'Engine.say', 'first line\nsecond line']) expect([no, looksLikeCommand(no)]).toEqual([no, false])
  })
  it('accepts only narrow rule prefixes', () => {
    for (const ok of ['gh pr close', 'git fetch', 'cargo publish']) expect([ok, isRulePrefix(ok)]).toEqual([ok, true])
    // `gh api` reaches everything on GitHub, like `gh` itself.
    for (const bad of ['gh', 'gh api', 'gh api graphql', 'node scripts', 'npm run', 'gh pr close 9', 'git push *', 'rm -rf /', '', 3, null]) expect([bad, isRulePrefix(bad)]).toEqual([bad, false])
  })
})

describe('changes', () => {
  it('reads what a checkout changed: since its branch left main, or only what is uncommitted', async () => {
    const repo = tempRepo()
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' })
    g('checkout', '-q', '-b', 'cp/1-work')
    fs.writeFileSync(path.join(repo, 'README.md'), 'hi\ncommitted line\n')
    g('commit', '-q', '-am', 'work')
    fs.writeFileSync(path.join(repo, 'README.md'), 'hi\ncommitted line\nloose line\n')
    fs.writeFileSync(path.join(repo, 'new file.txt'), 'fresh\n')

    const all = await git.changes(repo, 'main', 'all')
    expect(all).toMatchObject({ against: 'main', truncated: false })
    const files = parseDiff(all.diff)
    // A file git does not track yet is a new file; its name has a space.
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([['README.md', 'modified', 3, 1], ['new file.txt', 'added', 1, 0]])
    expect(files[0].hunks[0].lines.filter((l) => l.kind === 'add').map((l) => [l.new, l.text])).toEqual([[1, 'hi'], [2, 'committed line'], [3, 'loose line']])

    const loose = await git.changes(repo, 'main', 'uncommitted')
    expect(loose.against).toBe('the last commit')
    expect(parseDiff(loose.diff).map((f) => [f.path, f.additions])).toEqual([['README.md', 1], ['new file.txt', 1]])
    // Without a default branch to compare with, only the uncommitted part can be shown.
    expect((await git.changes(repo, null, 'all')).against).toBe('the last commit')
    await expect(git.changes(os.tmpdir(), 'main', 'all')).rejects.toThrow(/not a git repository/)
  })
  it('reads renames, deletions and binary files, and words the review message', () => {
    const diff = [
      'diff --git a/old name.ts b/new name.ts', 'similarity index 90%', 'rename from old name.ts', 'rename to new name.ts', 'index 1..2 100644', '--- a/old name.ts', '+++ b/new name.ts',
      '@@ -4,3 +4,3 @@ function x() {', ' keep', '-gone', '+here', '\\ No newline at end of file',
      'diff --git a/dead.ts b/dead.ts', 'deleted file mode 100644', 'index 1..0', '--- a/dead.ts', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye',
      'diff --git a/logo.png b/logo.png', 'index 1..2 100644', 'Binary files a/logo.png and b/logo.png differ',
    ].join('\n')
    const [renamed, deleted, binary] = parseDiff(diff)
    expect(renamed).toMatchObject({ path: 'new name.ts', from: 'old name.ts', status: 'renamed', additions: 1, deletions: 1 })
    expect(renamed.hunks[0].lines).toEqual([{ kind: 'same', text: 'keep', old: 4, new: 4 }, { kind: 'del', text: 'gone', old: 5, new: null }, { kind: 'add', text: 'here', old: null, new: 5 }])
    expect(deleted).toMatchObject({ path: 'dead.ts', status: 'deleted', deletions: 1 })
    expect(binary).toMatchObject({ path: 'logo.png', binary: true, hunks: [] })
    expect(reviewMessage([{ path: 'a.ts', line: 5, quote: '  here', text: ' Use the helper. ' }, { path: 'b.ts', line: 1, quote: '', text: 'Why?' }])).toBe(
      'Review comments on your changes:\n\n**a.ts:5**\n> here\nUse the helper.\n\n**b.ts:1**\n> (empty line)\nWhy?',
    )
  })
})

describe('git', () => {
  it('retries only GitHub-side hiccups', () => {
    expect(isTransient('HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)')).toBe(true)
    expect(isTransient('HTTP 502: Bad Gateway')).toBe(true)
    expect(isTransient('Post "https://api.github.com/graphql": net/http: request canceled (Client.Timeout exceeded) i/o timeout')).toBe(true)
    expect(isTransient('HTTP 401: Bad credentials')).toBe(false)
    expect(isTransient('GraphQL: Could not resolve to a Repository with the name x/y')).toBe(false)
  })

  it('reads owner/name from typed or pasted text', () => {
    expect(parseRepoSlug(' owner/repo ')).toBe('owner/repo')
    expect(parseRepoSlug('https://github.com/owner/my.repo.git')).toBe('owner/my.repo')
    expect(parseRepoSlug('https://github.com/owner/repo/')).toBe('owner/repo')
    expect(parseRepoSlug('git@github.com:a/b.git')).toBe('a/b')
    // Not a repository: other hosts, deeper paths, option-like or path-like input.
    for (const bad of ['https://gitlab.com/a/b', 'https://github.com/a/b/pull/3', 'repo', '--upload-pack=x/y', '../a/b', 'C:/code/repo', 'a/b c']) expect(parseRepoSlug(bad)).toBeNull()
  })

  it('parses slugs and worktree listings', () => {
    expect(git.parseGithubSlug('https://github.com/owner/repo.git')).toBe('owner/repo')
    expect(git.parseGithubSlug('git@github.com:a/b.git')).toBe('a/b')
    expect(git.parseGithubSlug('https://gitlab.com/a/b.git')).toBeNull()
    const w = git.parseWorktrees('worktree C:/r\nHEAD abc\nbranch refs/heads/main\n\nworktree C:/w/1\nHEAD def\ndetached\nlocked reason\n')
    expect(w[0].branch).toBe('main')
    expect(w[1]).toMatchObject({ detached: true, locked: true, branch: null })
  })
  it('creates worktrees and never discards uncommitted work without force', async () => {
    const repo = tempRepo()
    const wt = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-wt-')), 'task-1')
    const log: git.GitRun[] = []
    await expect(git.createWorktree(repo, wt, 'main', 'main', 'main', log)).rejects.toThrow(/protected/)
    await git.createWorktree(repo, wt, 'cp/1-fix', 'main', 'main', log)
    const info = await git.inspect(repo)
    expect(info.defaultBranch).toBe('main')
    expect(info.worktrees).toHaveLength(2)
    fs.writeFileSync(path.join(wt, 'b.txt'), 'wip')
    await expect(git.removeWorktree(repo, wt, false, log)).rejects.toThrow()
    expect(fs.existsSync(path.join(wt, 'b.txt'))).toBe(true)
    await git.removeWorktree(repo, wt, true, log)
    expect(fs.existsSync(wt)).toBe(false)
    await git.createWorktree(repo, wt, 'cp/1-fix', 'main', 'main', log)
    expect(log.some((r) => r.code !== 0)).toBe(true)
  })
})

describe('monitor', () => {
  it('sums process trees and survives pid cycles', () => {
    const procs: ProcInfo[] = [[1, null, 1, 10], [2, 1, 2, 20], [3, 2, 3, 30], [4, null, 50, 500]]
    expect(treeStat(procs, 1)).toEqual({ cpu: 6, memory: 60, processes: 3 })
    expect(treeStat([[1, 2, 1, 1], [2, 1, 1, 1]], 1).processes).toBe(2)
  })

  it('reads the process table from ps on macOS and Linux', () => {
    expect(parsePs('    1     0  0.0  1024\n   42     1 12.5  2048\nnot a process\n')).toEqual([
      [1, null, 0, 1024 * 1024],
      [42, 1, 12.5, 2048 * 1024],
    ])
  })
})

describe('processes', () => {
  // On Windows taskkill ends the tree, as before; this checks the process group used elsewhere.
  it.skipIf(!OWN_GROUP)('ends what an agent started along with the agent', async () => {
    const parent = spawn('sh', ['-c', 'sleep 60 & echo $!; wait'], { detached: OWN_GROUP, stdio: ['ignore', 'pipe', 'ignore'] })
    const child = Number(await new Promise<string>((resolve) => parent.stdout!.once('data', (d) => resolve(String(d).trim()))))
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    expect(alive(child)).toBe(true)
    killTree(parent.pid!)
    await new Promise((r) => parent.once('exit', r))
    for (let i = 0; i < 50 && alive(child); i++) await new Promise((r) => setTimeout(r, 20))
    expect(alive(child)).toBe(false)
  })
})

describe('server secrets', () => {
  it('seals tokens with a key only this user can read, kept across restarts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-key-'))
    const sealed = keyFile(dir).seal('sk-ant-oat01-example')
    expect(sealed).not.toContain('example')
    expect(keyFile(dir).unseal(sealed)).toBe('sk-ant-oat01-example')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'secret.key')).mode & 0o777).toBe(0o600)
    const tampered = Buffer.from(sealed, 'base64')
    tampered[tampered.length - 1]! ^= 1
    expect(() => keyFile(dir).unseal(tampered.toString('base64'))).toThrow()
  })
})

describe('session panes', () => {
  it('opens sessions side by side, up to four, and replaces the focused one from the list', () => {
    // Nothing open, then one session alone.
    expect(sessionPanes(null, ['a', 'b'])).toEqual([])
    expect(showInPane(null, [], 'a')).toEqual([['a'], 'a'])
    // Beside it, up to four; the newest has the focus.
    let [panes, active] = openInNewPane('a', ['a'], 'b')
    ;[panes, active] = openInNewPane(active, panes, 'c')
    ;[panes, active] = openInNewPane(active, panes, 'd')
    expect([panes, active]).toEqual([['a', 'b', 'c', 'd'], 'd'])
    // A fifth takes the place of the pane with the focus; one that is already open just gets the focus.
    expect(openInNewPane('b', panes, 'e')).toEqual([['a', 'e', 'c', 'd'], 'e'])
    expect(openInNewPane('b', panes, 'c')).toEqual([panes, 'c'])
    // A click in the list replaces the focused pane, or focuses the session's own pane.
    expect(showInPane('c', panes, 'x')).toEqual([['a', 'b', 'x', 'd'], 'x'])
    expect(showInPane('c', panes, 'a')).toEqual([panes, 'a'])
    // Closing keeps the others; the focus moves on only when its pane closed.
    expect(closeOnePane('c', panes, 'c')).toEqual([['a', 'b', 'd'], 'd'])
    expect(closeOnePane('a', panes, 'c')).toEqual([['a', 'b', 'd'], 'a'])
    expect(closeOnePane('a', ['a'], 'a')).toEqual([[], null])
    // A session selected from elsewhere is not among the panes: it shows alone.
    expect(sessionPanes('z', panes)).toEqual(['z'])
    expect(openInNewPane('z', panes, 'a')).toEqual([['z', 'a'], 'a'])
  })

  it('lists sessions under their repositories in the sidebar order', () => {
    const repo = (id: number) => ({ id, name: `r${id}` }) as Repo
    const x = (id: string, repoId: number | null, o: Partial<Session> = {}) => ({ id, repoId, status: 'ended', pinned: false, archived: false, startedAt: 0, lastActivity: 0, ...o }) as Session
    const sessions = [
      x('old', 1, { lastActivity: 1 }),
      x('new', 1, { lastActivity: 5 }),
      x('pinned', 1, { pinned: true }),
      x('busy', 1, { status: 'working', startedAt: 3 }),
      x('busier', 1, { status: 'waiting', startedAt: 4 }),
      x('gone', 9),
      x('none', null),
      x('stored', 2, { archived: true }),
    ]
    const groups = sessionGroups(sessions, [repo(2), repo(1)], false)
    // Every repository in its own order, even without sessions; those of none (or a removed one) last.
    expect(groups.map((g) => [g.repo?.id ?? null, g.sessions.map((s) => s.id)])).toEqual([
      [2, []],
      [1, ['pinned', 'busier', 'busy', 'new', 'old']],
      [null, ['gone', 'none']],
    ])
    expect(sessionGroups(sessions, [repo(2), repo(1)], true).map((g) => g.sessions.map((s) => s.id))).toEqual([['stored'], []])
    // Next and previous follow that order and wrap around.
    expect(stepSession(groups, 'old', 1)).toBe('gone')
    expect(stepSession(groups, 'none', 1)).toBe('pinned')
    expect(stepSession(groups, 'pinned', -1)).toBe('none')
    expect(stepSession(groups, null, -1)).toBe('none')
    expect(stepSession([], 'a', 1)).toBeNull()
  })
})

describe('store', () => {
  it('seeds workflows and the git safety rule', () => {
    const s = new Store()
    expect(s.workflows().map((w) => w.key)).toContain('pr-review')
    const rules = s.rules()
    expect(rules.some((r) => r.scope === 'global' && r.body.includes('main'))).toBe(true)
    expect(rules.filter((r) => r.scope === 'workflow')).toHaveLength(s.workflows().length)
    // The two everyday workflows come first and, unlike the others, with directives.
    expect(s.workflows().slice(0, 2).map((w) => w.name)).toEqual(['Project work', 'New app'])
    const body = (key: string) => rules.find((r) => r.workflow === key)!.body
    expect(body('project-work')).toContain("take the next unfinished item from the project's own plan")
    expect(body('new-app')).toContain('This repository is new')
    expect(body('bug-fix')).toBe('')
  })
  it('adds the project workflows to an existing database without touching the developer\'s own', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-store-')), 'fleet-pilot.db')
    // A database from before these workflows, where the developer already made one called "Project work".
    const old = new Store(file)
    old.close()
    const raw = new DatabaseSync(file)
    raw.exec("DELETE FROM rules WHERE workflow IN ('project-work', 'new-app'); DELETE FROM workflows WHERE key = 'new-app'; UPDATE workflows SET name = 'My project flow' WHERE key = 'project-work'; PRAGMA user_version = 1")
    // It also predates the choice of agent: every session in it was Claude's.
    raw.exec("ALTER TABLE tasks DROP COLUMN agent; ALTER TABLE sessions DROP COLUMN agent; ALTER TABLE sessions DROP COLUMN thread")
    // And pinning and archiving sessions.
    raw.exec("ALTER TABLE sessions DROP COLUMN pinned; ALTER TABLE sessions DROP COLUMN archived")
    // And workflows with a coder and a reviewer.
    raw.exec('ALTER TABLE workflows DROP COLUMN pipeline; ALTER TABLE tasks DROP COLUMN review')
    raw.exec("INSERT INTO sessions(id, title, cwd, model, status, started_at, last_activity) VALUES ('old', 't', '.', 'm', 'ended', 1, 1)")
    raw.prepare("INSERT INTO rules(scope, workflow, name, enabled, position, version, body, updated_at) VALUES ('workflow', 'project-work', 'Mine', 1, 500, 1, 'my own way', 0)").run()
    raw.close()
    const s = new Store(file)
    expect(s.workflows().find((w) => w.key === 'project-work')).toMatchObject({ name: 'My project flow', coder: null, reviewer: null, reviewRounds: 3 })
    expect(s.rules().filter((r) => r.workflow === 'project-work').map((r) => r.body)).toEqual(['my own way'])
    expect(s.rules().filter((r) => r.workflow === 'new-app').map((r) => r.body.slice(0, 31))).toEqual(['- This repository is new and ne'])
    expect(s.sessions(10)).toMatchObject([{ id: 'old', agent: 'claude', thread: null, pinned: false, archived: false }])
    s.close()
    // Opening it again adds nothing more.
    const again = new Store(file)
    expect(again.rules().filter((r) => r.workflow === 'new-app')).toHaveLength(1)
    again.close()
  })
  it('keeps who codes and who reviews in a workflow, and how far the review of a task has got', () => {
    const s = new Store()
    const wf = s.workflows().find((w) => w.key === 'bug-fix')!
    s.upsertWorkflow({ ...wf, reviewer: { agent: 'codex', model: 'codex-fast', effort: 'low' }, reviewRounds: 2 })
    expect(s.workflows().find((w) => w.key === 'bug-fix')).toMatchObject({ name: wf.name, coder: null, reviewer: { agent: 'codex', model: 'codex-fast', effort: 'low' }, reviewRounds: 2 })
    const t = s.insertTask({
      id: 0, title: 'Fix', description: '', repoId: null, workflow: 'bug-fix', agent: 'claude', source: 'manual', sourceNumber: null, sourceUrl: null, priority: 1, position: 0, status: 'running',
      assignedSession: null, sessionId: null, branch: null, worktree: null, attempts: 0, error: null, result: null, createdAt: 1, updatedAt: 1, startedAt: null, finishedAt: null, review: null,
    })
    expect(s.tasks()[0]!.review).toBeNull()
    s.updateTask({ ...t, review: { coder: 'a', reviewer: 'b', round: 1, approved: false } })
    expect(s.tasks()[0]!.review).toEqual({ coder: 'a', reviewer: 'b', round: 1, approved: false })
  })
  it('versions rules only when they change', () => {
    const s = new Store()
    const r = s.insertRule('global', null, null, 'Style', 'v1', 'created')
    expect(s.saveRuleBody(r.id, 'v1', 'noop').version).toBe(1)
    expect(s.saveRuleBody(r.id, 'v2', 'edit').version).toBe(2)
    expect(s.ruleVersions(r.id).map((v) => v.version)).toEqual([2, 1])
  })
  it('recovers live sessions and fills new settings with defaults', () => {
    const s = new Store()
    s.upsertSession({
      id: 'abc', taskId: null, repoId: null, title: 't', cwd: '.', model: '', status: 'working', startedAt: 1, endedAt: null, lastActivity: 1,
      costUsd: 0.5, inputTokens: 1, outputTokens: 2, turns: 1, instructions: '', rulesUsed: [{ ruleId: 1, version: 3, name: 'x' }], pid: 42, error: null, agent: 'codex', thread: 'thr_1', pinned: true, archived: false,
    })
    expect(s.recoverAfterRestart()).toEqual([{ id: 'abc', taskId: null }])
    expect(s.sessions(10)[0]).toMatchObject({ status: 'stopped', rulesUsed: [{ version: 3 }], agent: 'codex', thread: 'thr_1', pinned: true, archived: false })
    expect(s.settings().mergePolicy).toBe('allow')
    // Databases from the Rust app: snake_case settings and rule refs.
    s.saveSettings({ max_concurrent: 3, theme: 'light', bogus: 1 } as never)
    expect(s.settings()).toMatchObject({ maxConcurrent: 3, theme: 'light', stallMinutes: 10 })
    expect('bogus' in s.settings()).toBe(false)
    s.saveSettings({ ...s.settings(), maxConcurrent: 4 })
    expect(s.settings().maxConcurrent).toBe(4)
  })
})

describe('attached images', () => {
  const [a, b] = [`${'0a'.repeat(16)}.png`, `${'f1'.repeat(16)}.jpg`]
  it('names images after the text and reads them back', () => {
    const message = withImages(' compare these ', [a, b])
    expect(message).toBe(`compare these\n\n![image](attachment:${a})\n![image](attachment:${b})`)
    expect(splitImages(message)).toEqual({ text: 'compare these\n\n[Image #1]\n[Image #2]', images: [a, b] })
    expect(withoutImages(message)).toBe('compare these')
    expect(withImages('', [a])).toBe(`![image](attachment:${a})`)
    // Without images a message is left exactly as it is.
    expect(withImages('plain', [])).toBe('plain')
    expect(splitImages('  spaced  ')).toEqual({ text: '  spaced  ', images: [] })
  })
  it('knows a stored image by its name', () => {
    expect([a, b].map(isAttachment)).toEqual([true, true])
    expect(['../x.png', 'x.png', `${a}/../y`, `${'0a'.repeat(16)}.svg`].map(isAttachment)).toEqual([false, false, false, false])
    expect([a, b].map(imageMime)).toEqual(['image/png', 'image/jpeg'])
  })
  it('keeps a file under its own name, made safe, and tells the agent where to read it', () => {
    const id = '7e'.repeat(16)
    const stored = storedFileName(id, '../Q3 report (final).pdf')
    expect(stored).toBe(`${id}-_Q3_report_final_.pdf`)
    expect(storedFileName(id, '..')).toBe(`${id}-file`)
    expect([stored, `${id}-notes.txt`].map(isAttachment)).toEqual([true, true])
    expect([`${id}-a/b`, `${id}-`, `${id}x.txt`].map(isAttachment)).toEqual([false, false, false])
    expect(fileLabel(stored)).toBe('_Q3_report_final_.pdf')

    const message = withAttachments('read this', [fileMark('Q3 report.pdf', stored), imageMark(a)])
    expect(message).toBe(`read this\n\n[Q3 report.pdf](attachment:${stored})\n![image](attachment:${a})`)
    // The agent gets the file's path in the words and the image as an image.
    expect(splitImages(withFilePaths(message, (n) => `/data/attachments/${n}`))).toEqual({ text: `read this\n\n[Attached file "Q3 report.pdf": /data/attachments/${stored}]\n[Image #1]`, images: [a] })
    expect(withoutImages(message)).toBe('read this\n\nQ3 report.pdf')
    expect(parseInline(`see [Q3 report.pdf](attachment:${stored})`)).toEqual(['see ', { t: 'file', name: stored, label: 'Q3 report.pdf' }])
  })
})

describe('markdown', () => {
  it('reads inline formatting and leaves the rest as text', () => {
    expect(parseInline('**Still to do:** close #2129 (`gh pr close 2129`), see https://example.com/pr/1.')).toEqual([
      { t: 'bold', children: ['Still to do:'] },
      ' close #2129 (',
      { t: 'code', text: 'gh pr close 2129' },
      '), see ',
      { t: 'link', href: 'https://example.com/pr/1', children: ['https://example.com/pr/1'] },
      '.',
    ])
    expect(parseInline('a [docs](https://example.com/a_b) and *one* thing')).toEqual(['a ', { t: 'link', href: 'https://example.com/a_b', children: ['docs'] }, ' and ', { t: 'italic', children: ['one'] }, ' thing'])
    // Not formatting: arithmetic, snake_case, a lone star, code with stars inside, and a script link.
    for (const plain of ['2 * 3 * 4', 'snake_case_name and __init__', 'a * b', '[x](javascript:alert(1))']) expect(parseInline(plain)).toEqual([plain])
    expect(parseInline('`**not bold**`')).toEqual([{ t: 'code', text: '**not bold**' }])
    // An attached image is the only image shown; one from anywhere else stays text.
    const name = `${'ab'.repeat(16)}.png`
    expect(parseInline(`see ![image](attachment:${name})`)).toEqual(['see ', { t: 'image', name }])
    for (const plain of ['![x](attachment:../secret.png)', '![x](file:///C:/secret.png)']) expect(parseInline(plain)).toEqual([plain])
  })
  it('links issue and pull request references when it knows the repository', () => {
    const issues = 'https://github.com/acme/editor/issues/'
    const link = (n: string) => ({ t: 'link', href: issues + n, children: [`#${n}`] })
    expect(parseInline('failing on main since #2722 (see **#2719**).', issues)).toEqual(['failing on main since ', link('2722'), ' (see ', { t: 'bold', children: [link('2719')] }, ').'])
    // Not references: part of a word or path, inside code, a heading marker, or with no repository known.
    for (const plain of ['item#12', 'a/#34', 'color &#35;', '## 5 things']) expect(parseInline(plain, issues)).toEqual([plain])
    expect(parseInline('`#7`', issues)).toEqual([{ t: 'code', text: '#7' }])
    expect(parseInline('since #2722')).toEqual(['since #2722'])
    expect(parseMarkdown('- closes #9', issues)).toEqual([{ t: 'list', items: [{ depth: 0, marker: '-', inline: ['closes ', link('9')] }] }])
  })
  it('reads headings, lists, code, tables, quotes and rules', () => {
    const blocks = parseMarkdown(['## Result', '', 'All merged.', 'Second line.', '', '1. First', '   - nested **item**', '     continued', '2. Second', '', '```ts', 'const a = **1**', '```', '', '| PR | State |', '|----|:-----:|', '| #1 | `ok` |', '', '> note', '> more', '', '---', 'tail'].join('\n'))
    expect(blocks.map((b) => b.t)).toEqual(['h', 'p', 'list', 'code', 'table', 'quote', 'hr', 'p'])
    expect(blocks[1]).toEqual({ t: 'p', inline: ['All merged.\nSecond line.'] })
    expect(blocks[2]).toEqual({
      t: 'list',
      items: [
        { depth: 0, marker: '1.', inline: ['First'] },
        { depth: 1, marker: '-', inline: ['nested ', { t: 'bold', children: ['item'] }, '\ncontinued'] },
        { depth: 0, marker: '2.', inline: ['Second'] },
      ],
    })
    expect(blocks[3]).toEqual({ t: 'code', lang: 'ts', text: 'const a = **1**' })
    expect(blocks[4]).toEqual({ t: 'table', head: [['PR'], ['State']], rows: [[['#1'], [{ t: 'code', text: 'ok' }]]] })
    expect(blocks[5]).toEqual({ t: 'quote', inline: ['note\nmore'] })
  })
  it('copes with a message cut off inside a code block', () => {
    expect(parseMarkdown('Run:\n```\nnpm test')).toEqual([{ t: 'p', inline: ['Run:'] }, { t: 'code', lang: '', text: 'npm test' }])
    expect(parseMarkdown('')).toEqual([])
  })
})

describe('spend', () => {
  it('adds up sessions by start time and by task', () => {
    const sessions = [{ costUsd: 1.5, startedAt: 100, taskId: 1 }, { costUsd: 2, startedAt: 200, taskId: 1 }, { costUsd: 4, startedAt: 300, taskId: null }]
    expect(spend(sessions)).toBe(7.5)
    expect(spend(sessions, 200)).toBe(6)
    expect(spend(sessions, 0, 1)).toBe(3.5)
    expect(spend(sessions, 0, 9)).toBe(0)
  })
})
