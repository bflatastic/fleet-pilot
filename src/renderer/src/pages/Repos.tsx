// Repository registry: projects, branches, worktrees, rules and sessions per repository.

import { FolderGit2, FolderOpen, FolderPlus, GitBranch, Hammer, HardDrive, Import, Play, Plus, RefreshCw, Sparkles, SquareTerminal, Trash2 } from 'lucide-react'

import type { AppState } from '../../../shared/api'
import type { Id, Repo, Script } from '../../../shared/model'
import { ActionButtons, Badge, Banner, Code, DetailHeader, Dot, EmptyState, KeyValues, PageHeader, Row, SESSION_TONE, Section, Spinner, SplitView, Toggle } from '../components/ui'
import { ago, bytes, duration } from '../lib/format'
import { closeDetail, confirmFreeSpace, confirmThen, go, openDialog, openRule, openSession, openTask, send, ui, useUi, type Actions } from '../lib/store'
import { REMOTE } from '../lib/web-api'
import { isActive, isLive, isTaskBranch, WORKFLOW_PROJECT } from '../../../shared/model'

const addRepo = (projectId: Id | null) => openDialog({ kind: 'addRepo', projectId })

export function ReposPage({ s }: { s: AppState }) {
  const selected = useUi((u) => u.selection.repo)
  const repo = s.repos.find((r) => r.id === selected)
  const loose = s.repos.filter((r) => r.projectId == null || !s.projects.some((p) => p.id === r.projectId))
  return (
    <>
      <PageHeader
        title="Repositories"
        subtitle={`${s.repos.length} registered · ${s.projects.length} projects${s.disk ? ` · ${bytes(s.disk.free)} free on the worktree disk` : ''}`}
        actions={
          <>
            <button className="btn btn-sm btn-ghost" disabled={s.disk?.freeing} title="Delete build output from the worktrees of tasks that are not running" onClick={confirmFreeSpace}>
              <HardDrive size={15} /> {s.disk?.freeing ? 'Freeing space…' : 'Free space'}
            </button>
            <button className="btn btn-sm" onClick={() => openDialog({ kind: 'newProject' })}>
              <FolderPlus size={15} /> New project
            </button>
            <button className="btn btn-sm" onClick={() => openDialog({ kind: 'addRepo', projectId: null, source: 'new' })}>
              <Sparkles size={15} /> New app
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => addRepo(null)}>
              <Plus size={15} /> Add repository
            </button>
          </>
        }
      />
      <SplitView
        id="repos"
        list={
          !s.repos.length && !s.projects.length && !s.cloning.length ? (
            <div className="surface">
              <EmptyState
                icon={FolderGit2}
                title="No repositories yet"
                body="Pick a repository from GitHub and Fleet Pilot clones it for you, or point it at a checkout you already have. Agents then work in isolated worktrees next to it."
                action={<button className="btn btn-primary btn-sm" onClick={() => addRepo(null)}><Plus size={15} /> Add repository</button>}
              />
            </div>
          ) : (
            <div className="space-y-5">
              {s.cloning.length > 0 && (
                <div>
                  {s.cloning.map((slug) => (
                    <div key={slug} className="flex min-h-10 items-center gap-3 px-3 py-2" role="status">
                      <span className="loading loading-spinner loading-xs text-primary" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{slug.split('/')[1]}</div>
                        <div className="faint truncate text-xs">Cloning {slug} into {s.cloneRoot}…</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {s.projects.map((p) => {
                const repos = s.repos.filter((r) => r.projectId === p.id)
                return (
                  <div key={p.id}>
                    <div className="section-label mb-1.5 flex items-center gap-2 px-3">
                      {p.name}
                      <div className="ml-auto flex gap-1 normal-case">
                        <button className="btn btn-ghost btn-xs btn-square" title="Add a repository to this project" onClick={() => addRepo(p.id)}><Plus size={13} /></button>
                        {!repos.length && <button className="btn btn-ghost btn-xs btn-square" title="Delete empty project" onClick={() => send({ type: 'deleteProject', id: p.id })}><Trash2 size={13} /></button>}
                      </div>
                    </div>
                    {!repos.length && <p className="faint px-3 text-xs">No repositories in this project yet.</p>}
                    {repos.map((r) => <RepoRow key={r.id} s={s} r={r} selected={selected === r.id} />)}
                  </div>
                )
              })}
              {loose.length > 0 && (
                <div>
                  {s.projects.length > 0 && <div className="section-label mb-1.5 px-3">No project</div>}
                  {loose.map((r) => <RepoRow key={r.id} s={s} r={r} selected={selected === r.id} />)}
                </div>
              )}
            </div>
          )
        }
        detail={repo ? <RepoDetail key={repo.id} s={s} r={repo} /> : null}
      />
    </>
  )
}

/** What can be done to a repository: the buttons of its detail and the lines of its right-click menu. */
const repoActions = (r: Repo): Actions => [
  {
    label: 'Work on this project',
    hint: "A task with the Project work workflow: Claude reads where the project stands and carries on. Say what to do, or leave the instructions empty to follow the project's own plan.",
    icon: Hammer,
    tone: 'primary',
    run: () => openDialog({ kind: 'newTask', repoId: r.id, workflow: WORKFLOW_PROJECT, title: `Continue work on ${r.name}` }),
  },
  { label: 'New task here', icon: Plus, run: () => openDialog({ kind: 'newTask', repoId: r.id }) },
  { label: 'New session', icon: SquareTerminal, run: () => openDialog({ kind: 'newSession', repoId: r.id }) },
  { label: 'Refresh', icon: RefreshCw, run: () => send({ type: 'refreshRepo', id: r.id }) },
  { label: 'Import rules', hint: 'Import CLAUDE.md, AGENTS.md, copilot instructions and CONTRIBUTING.md as versioned repository rules', icon: Import, run: () => send({ type: 'importRepoRules', repoId: r.id }) },
  {
    label: 'Remove',
    icon: Trash2,
    tone: 'danger',
    run: () => confirmThen(`Remove ${r.name}?`, 'Fleet Pilot forgets this repository and its rules. Nothing on disk is deleted: the checkout, worktrees and branches stay as they are.', 'Remove repository', true, [{ type: 'removeRepo', id: r.id }]),
  },
]

function RepoRow({ s, r, selected }: { s: AppState; r: Repo; selected: boolean }) {
  const live = s.sessions.filter((x) => x.repoId === r.id && isLive(x.status)).length
  const info = s.repoInfo[r.id]
  const dirty = info?.status === 'ready' ? info.value.dirtyFiles : 0
  return (
    <Row
      selected={selected}
      onClick={() => ui.set((u) => ({ selection: { ...u.selection, repo: r.id } }))}
      // Removing stands apart at the end; the folder opens on the computer, so not from a phone.
      menu={() => [repoActions(r).slice(0, -1), [!REMOTE && { label: 'Open in Explorer', icon: FolderOpen, run: () => window.api.openPath(r.path) }], repoActions(r).slice(-1)]}
    >
      <FolderGit2 size={17} className="shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{r.name}</div>
        <div className="faint truncate font-mono text-xs">{r.path}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {r.github ? <span className="muted text-xs">{r.github}</span> : <Badge tone="ghost">No GitHub remote</Badge>}
        {dirty > 0 && <Badge tone="warning">{dirty} uncommitted</Badge>}
        {live > 0 && <Badge tone="primary">{live} running</Badge>}
      </div>
    </Row>
  )
}

/** `every 15 min`, `every 6 h`. */
const every = (m: number) => (m % 60 ? `every ${m} min` : `every ${m / 60} h`)

function ScriptRow({ x }: { x: Script }) {
  const last = x.last
  const tone = x.running ? 'primary' : !last ? 'ghost' : last.code === 0 ? 'success' : 'error'
  return (
    <div className="rounded-field border hairline bg-base-200/60 px-3 py-2">
      <div className="flex items-center gap-2">
        <Dot tone={tone} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{x.name}</div>
          <div className="faint truncate font-mono text-xs" title={x.command}>{x.command}</div>
        </div>
        <button className="btn btn-ghost btn-xs btn-square" title="Run now" disabled={x.running} onClick={() => send({ type: 'runScript', id: x.id })}>
          {x.running ? <span className="loading loading-spinner loading-xs" /> : <Play size={13} />}
        </button>
        <Toggle label={`Run ${x.name} on its schedule`} checked={x.enabled} onChange={(on) => send({ type: 'enableScript', id: x.id, on })} />
        <button className="btn btn-ghost btn-xs btn-square" title="Delete script" onClick={() => confirmThen(`Delete “${x.name}”?`, 'It stops running on its schedule. The command itself is not touched.', 'Delete', true, [{ type: 'removeScript', id: x.id }])}>
          <Trash2 size={13} />
        </button>
      </div>
      <div className="faint mt-1 text-xs">
        {x.enabled ? every(x.everyMinutes) : 'Off'}
        {x.running ? ' · running now' : last ? ` · last ran ${ago(last.at)} for ${duration(last.ms)}${last.code === 0 ? '' : last.code == null ? ', stopped' : `, failed (exit code ${last.code})`}` : ' · not run yet'}
      </div>
      {last?.output && (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Output</summary>
          <div className="mt-1"><Code>{last.output}</Code></div>
        </details>
      )}
    </div>
  )
}

function RepoDetail({ s, r }: { s: AppState; r: Repo }) {
  const info = s.repoInfo[r.id]
  const g = s.github[r.id]
  const rules = s.rules.filter((x) => x.scope === 'repo' && x.repoId === r.id)
  const sessions = s.sessions.filter((x) => x.repoId === r.id).slice(0, 8)
  const scripts = s.scripts.filter((x) => x.repoId === r.id)
  // A script is any command: from a phone, only where its terminal is allowed (see main/remote.ts).
  const canAdd = !REMOTE || s.settings.remoteTerminal
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  return (
    <div>
      <DetailHeader title={r.name} onClose={closeDetail}>
        <span className="faint truncate font-mono text-xs">{r.path}</span>
        <button className="desktop-only btn btn-ghost btn-xs btn-square" title="Open in Explorer" onClick={() => window.api.openPath(r.path)}><FolderOpen size={13} /></button>
      </DetailHeader>
      <div className="flex flex-wrap gap-2">
        <ActionButtons items={repoActions(r)} />
      </div>

      <Section label="Details">
        <KeyValues
          rows={[
            [
              'Project',
              <select key="p" className="select select-xs w-48" value={r.projectId ?? ''} onChange={(e) => send({ type: 'setRepoProject', repoId: r.id, projectId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">None</option>
                {s.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>,
            ],
            ['GitHub', r.github ? <button key="g" className="link link-primary" onClick={() => window.api.openExternal(`https://github.com/${r.github}`)}>{r.github}</button> : <span className="faint">No GitHub remote on origin</span>],
            ['Default branch', <span key="d" className="font-mono text-xs">{r.defaultBranch}</span>],
            ...(info?.status === 'ready'
              ? ([
                  ['Checked out', <span key="c" className="font-mono text-xs">{info.value.currentBranch ?? 'detached'}</span>],
                  ['Uncommitted', <span key="u" className={info.value.dirtyFiles ? 'text-warning' : ''}>{info.value.dirtyFiles} files</span>],
                ] as [string, React.ReactNode][])
              : []),
            ...(g ? ([['On GitHub', <button key="o" className="link link-hover" onClick={() => go('github')}>{g.issues.length} issues · {g.prs.length} pull requests</button>]] as [string, React.ReactNode][]) : []),
          ]}
        />
      </Section>

      {!info || info.status === 'loading' ? (
        <div className="mt-6"><Spinner label="Reading branches and worktrees…" /></div>
      ) : info.status === 'failed' ? (
        <div className="mt-6"><Banner tone="error">{info.error}</Banner></div>
      ) : (
        <>
          <Section label={`Worktrees (${info.value.worktrees.length})`}>
            <div className="space-y-2">
              {info.value.worktrees.map((wt) => {
                const main = norm(wt.path) === norm(info.value.root)
                const task = s.tasks.find((t) => t.worktree && norm(t.worktree) === norm(wt.path))
                const busy = task != null && isActive(task.status)
                return (
                  <div key={wt.path} className="flex items-center gap-3 rounded-field border hairline bg-base-200/60 px-3 py-2">
                    <GitBranch size={15} className={main ? 'opacity-40' : 'text-primary'} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm">
                        <span className="font-mono font-medium">{wt.branch ?? 'detached'}</span>
                        {main && <Badge tone="neutral">Main checkout</Badge>}
                        {wt.locked && <Badge tone="warning">Locked</Badge>}
                        {wt.prunable && <Badge tone="error">Missing on disk</Badge>}
                        {task && <button className="link link-hover text-xs" onClick={() => openTask(task.id)}>task #{task.id}</button>}
                      </div>
                      <div className="faint truncate font-mono text-xs">{wt.path}</div>
                    </div>
                    <button className="desktop-only btn btn-ghost btn-xs btn-square" title="Open in Explorer" onClick={() => window.api.openPath(wt.path)}><FolderOpen size={13} /></button>
                    {!main && (
                      <div className="dropdown dropdown-end">
                        <button tabIndex={0} className="btn btn-ghost btn-xs btn-square" disabled={busy} title={busy ? 'In use by a running task' : 'Remove worktree'}>
                          <Trash2 size={13} />
                        </button>
                        <ul tabIndex={0} className="dropdown-content menu menu-sm z-10 w-72 rounded-box border hairline bg-base-100 p-1 shadow-xl">
                          <li>
                            <button onClick={() => confirmThen('Remove worktree?', `Removes ${wt.path} with git worktree remove. Git refuses if it has uncommitted changes, so nothing is lost; the branch is kept.`, 'Remove', false, [{ type: 'removeWorktree', repoId: r.id, path: wt.path, force: false }])}>
                              Remove (keeps uncommitted work safe)
                            </button>
                          </li>
                          <li>
                            <button className="text-error" onClick={() => confirmThen('Discard uncommitted changes?', `Force-removes ${wt.path} and permanently deletes any uncommitted changes in it. Commits on its branch are kept.`, 'Force remove', true, [{ type: 'removeWorktree', repoId: r.id, path: wt.path, force: true }])}>
                              Force remove (discard changes)…
                            </button>
                          </li>
                        </ul>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </Section>
          <Section label={`Branches (${info.value.branches.length})`}>
            <div className="flex flex-wrap gap-1.5">
              {info.value.branches.slice(0, 80).map((b) => (
                <Badge key={b} tone={isTaskBranch(b) ? 'primary' : b === r.defaultBranch ? 'success' : 'neutral'} className="font-mono">
                  {b}
                </Badge>
              ))}
            </div>
          </Section>
        </>
      )}

      <Section
        label="Repository rules"
        action={<button className="btn btn-ghost btn-xs btn-square" title="New repository rule" onClick={() => openDialog({ kind: 'newRule', scope: 'repo', repoId: r.id, workflow: null })}><Plus size={13} /></button>}
      >
        {!rules.length && <p className="faint text-sm">None yet. Import CLAUDE.md / AGENTS.md or add a rule.</p>}
        {rules.map((rule) => (
          <div key={rule.id} className="flex items-center gap-2 text-sm">
            <Dot tone={rule.enabled ? 'success' : 'ghost'} />
            <button className="link link-hover" onClick={() => openRule(rule.id)}>{rule.name}</button>
            <span className="faint text-xs">v{rule.version}{rule.enabled ? '' : ' · disabled'}</span>
          </div>
        ))}
      </Section>
      <Section
        label="Scripts"
        action={<button className="btn btn-ghost btn-xs btn-square" disabled={!canAdd} title={canAdd ? 'New script' : 'Allow the terminal for phone access to add scripts from here'} onClick={() => openDialog({ kind: 'newScript', repoId: r.id })}><Plus size={13} /></button>}
      >
        {!scripts.length && <p className="faint text-sm">None yet. A script runs here on a schedule, without an agent: bringing branches up to date, say.</p>}
        <div className="space-y-2">
          {scripts.map((x) => <ScriptRow key={x.id} x={x} />)}
        </div>
      </Section>
      {sessions.length > 0 && (
        <Section label="Recent sessions">
          {sessions.map((x) => (
            <div key={x.id} className="flex items-center gap-2 text-sm">
              <Dot tone={SESSION_TONE[x.status]} />
              <button className="link link-hover min-w-0 truncate" onClick={() => openSession(x.id)}>{x.title}</button>
              <span className="faint shrink-0 text-xs">{ago(x.lastActivity)}</span>
            </div>
          ))}
        </Section>
      )}
    </div>
  )
}
