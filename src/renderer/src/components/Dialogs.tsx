// Modal dialogs: creation forms, confirmations and GitHub write approvals.

import { Check, FolderOpen, Lock, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import type { AppState, Loadable } from '../../../shared/api'
import { BATCH_MAX, REPEAT_MINUTES } from '../../../shared/api'
import { MERGE_METHOD_LABEL, parseRepoSlug, type MergeMethod, type RemoteRepo } from '../../../shared/github'
import type { AgentKind, AgentProfile, Id, Workflow } from '../../../shared/model'
import { AGENT_EFFORTS, AGENT_LABEL, agentChoices, CLAUDE_MODELS, isTerminal, nonStopSessions, WORKFLOW_TRIAGE } from '../../../shared/model'
import { agoIso, priorityLabel } from '../lib/format'
import { closeDialog, go, send, useUi, type Dialog, type RepoSource } from '../lib/store'
import { REMOTE } from '../lib/web-api'
import { AttachmentTray, useAttachments } from './Attachments'
import { Badge, Banner, Chip, Kbd, SearchInput, Segmented, Spinner, Toggle } from './ui'

function Modal({ title, children, footer, width = 'w-[560px]' }: { title: string; children: ReactNode; footer: ReactNode; width?: string }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && closeDialog()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
  return (
    // On a phone, dialogs are sheets that rise from the bottom edge.
    <div className="modal modal-open max-md:modal-bottom" onMouseDown={(e) => e.target === e.currentTarget && closeDialog()}>
      <div className={`modal-box sheet ${width} max-w-[calc(100vw-2rem)] border hairline p-6 shadow-2xl max-md:w-full max-md:max-w-full max-md:border-x-0 max-md:border-b-0 max-md:pb-[max(1.5rem,env(safe-area-inset-bottom))]`}>
        <div className="mb-5 flex items-center justify-between">
          <h3 className="text-lg font-semibold">{title}</h3>
          <button className="btn btn-ghost btn-sm btn-square -mr-2" onClick={closeDialog} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="space-y-4">{children}</div>
        <div className="modal-action mt-6">{footer}</div>
      </div>
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="fieldset p-0">
      <legend className="fieldset-legend pt-0 text-xs font-medium text-base-content/70">{label}</legend>
      {children}
      {hint && <p className="label text-xs whitespace-normal">{hint}</p>}
    </fieldset>
  )
}

function Footer({ confirm, disabled, danger, onConfirm }: { confirm: string; disabled?: boolean; danger?: boolean; onConfirm: () => void }) {
  return (
    <>
      <button className="btn btn-ghost" onClick={closeDialog}>
        Cancel
      </button>
      <button className={`btn ${danger ? 'btn-error' : 'btn-primary'}`} disabled={disabled} onClick={onConfirm}>
        {confirm}
      </button>
    </>
  )
}

export function RepoSelect({ s, value, onChange, none }: { s: AppState; value: Id | null; onChange: (v: Id | null) => void; none?: string }) {
  return (
    <select className="select select-sm w-full" value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      {none ? <option value="">{none}</option> : <option value="" disabled>Choose repository</option>}
      {s.repos.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </select>
  )
}

/** The agent a workflow has do its work, if it names one. */
export const coderOf = (s: AppState, key: string | null) => s.workflows.find((w) => w.key === key)?.coder?.agent

export function WorkflowSelect({ s, value, onChange }: { s: AppState; value: string | null; onChange: (v: string | null) => void }) {
  return (
    <select className="select select-sm w-full" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">No workflow</option>
      {s.workflows.map((w) => (
        <option key={w.key} value={w.key}>
          {w.name}
        </option>
      ))}
    </select>
  )
}

export function PrioritySelect({ value, onChange, className = 'w-full' }: { value: number; onChange: (v: number) => void; className?: string }) {
  return (
    <select className={`select select-sm ${className}`} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {[3, 2, 1, 0].map((p) => (
        <option key={p} value={p}>
          {priorityLabel(p)}
        </option>
      ))}
    </select>
  )
}

/** Which agent does the work. Shown once there is a choice: another agent's CLI is installed. */
/** `also`: for a task, more agents that each get their own copy of it, to compare what they make. */
function AgentField({ s, value, onChange, also, onAlso }: { s: AppState; value: AgentKind; onChange: (v: AgentKind) => void; also?: AgentKind[]; onAlso?: (v: AgentKind[]) => void }) {
  const options = agentChoices(s.env, value)
  if (options.length < 2) return null
  return (
    <Field label="Agent" hint={also?.length ? 'Each agent gets its own copy of the task and its own worktree, so you can compare what they make.' : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented value={value} options={options} onChange={onChange} />
        {also && onAlso && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="faint text-xs">Also give it to</span>
            {options
              .filter(([a]) => a !== value)
              .map(([a, label]) => {
                const on = also.includes(a)
                return (
                  <button key={a} type="button" aria-pressed={on} className={`btn btn-xs ${on ? 'btn-primary' : 'btn-ghost border-base-content/10'}`} onClick={() => onAlso(on ? also.filter((x) => x !== a) : [...also, a])}>
                    {label}
                  </button>
                )
              })}
          </div>
        )}
      </div>
    </Field>
  )
}

function NewTask({ s, repoId, ...preset }: { s: AppState; repoId?: Id | null; workflow?: string; title?: string }) {
  const [agent, setAgent] = useState(coderOf(s, preset.workflow ?? null) ?? s.settings.agent)
  const [also, setAlso] = useState<AgentKind[]>([])
  const [title, setTitle] = useState(preset.title ?? '')
  const [description, setDescription] = useState('')
  const [repo, setRepo] = useState<Id | null>(repoId ?? (s.repos.length === 1 ? s.repos[0].id : null))
  const [workflow, setWorkflow] = useState<string | null>(preset.workflow ?? null)
  const pickWorkflow = (w: string | null) => {
    setWorkflow(w)
    setAgent(coderOf(s, w) ?? agent)
  }
  const [priority, setPriority] = useState(1)
  const [approved, setApproved] = useState(false)
  const [dependsOn, setDependsOn] = useState<Id[]>([])
  const images = useAttachments()
  const valid = title.trim() && repo != null
  const submit = async () => {
    if (!valid) return
    const instructions = await images.attachTo(description)
    if (instructions == null) return
    // With several agents, each task says whose it is.
    const agents = [agent, ...also.filter((a) => a !== agent)]
    for (const a of agents) {
      send({ type: 'createTask', task: { title: agents.length > 1 ? `${title.trim()} (${AGENT_LABEL[a]})` : title, description: instructions, repoId: repo, workflow, priority, source: 'manual', sourceNumber: null, sourceUrl: null, approved, dependsOn, agent: a } })
    }
    closeDialog()
  }
  const candidates = s.tasks.filter((t) => !isTerminal(t.status)).slice(-12)
  return (
    <Modal title="New task" footer={<Footer confirm={also.some((a) => a !== agent) ? 'Create tasks' : 'Create task'} disabled={!valid} onConfirm={submit} />}>
      <Field label="Title">
        <input autoFocus className="input input-sm w-full" placeholder={`What should ${AGENT_LABEL[agent]} do?`} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </Field>
      <div className="grid gap-3 md:grid-cols-[2fr_1.5fr_1fr]">
        <Field label="Repository">
          <RepoSelect s={s} value={repo} onChange={setRepo} />
        </Field>
        <Field label="Workflow">
          <WorkflowSelect s={s} value={workflow} onChange={pickWorkflow} />
        </Field>
        <Field label="Priority">
          <PrioritySelect value={priority} onChange={setPriority} />
        </Field>
      </div>
      <AgentField s={s} value={agent} onChange={setAgent} also={also} onAlso={setAlso} />
      <Field label="Instructions">
        <textarea className="textarea textarea-sm h-36 w-full" placeholder="Context, acceptance criteria, links… (Markdown)" value={description} onChange={(e) => setDescription(e.target.value)} {...images.box} />
        <AttachmentTray images={images} />
      </Field>
      {candidates.length > 0 && (
        <Field label="Runs after">
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((t) => {
              const on = dependsOn.includes(t.id)
              return (
                <button key={t.id} className={`btn btn-xs ${on ? 'btn-primary' : 'btn-ghost border-base-content/10'}`} onClick={() => setDependsOn(on ? dependsOn.filter((x) => x !== t.id) : [...dependsOn, t.id])}>
                  #{t.id} {t.title.slice(0, 28)}
                </button>
              )
            })}
          </div>
        </Field>
      )}
      <label className="flex cursor-pointer items-center gap-3 text-sm">
        <Toggle checked={approved} onChange={setApproved} />
        Approve now (skip the approval step)
      </label>
    </Modal>
  )
}

function NewSession({ s, repoId }: { s: AppState; repoId?: Id | null }) {
  const [repo, setRepo] = useState<Id | null>(repoId ?? null)
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [workflow, setWorkflow] = useState<string | null>(null)
  const [useWorktree, setUseWorktree] = useState(true)
  const [agent, setAgent] = useState(s.settings.agent)
  const pickWorkflow = (w: string | null) => {
    setWorkflow(w)
    setAgent(coderOf(s, w) ?? agent)
  }
  const images = useAttachments()
  const ready = prompt.trim() !== '' || images.images.length > 0
  const submit = async () => {
    if (!ready) return
    const first = await images.attachTo(prompt)
    if (first == null) return
    send({ type: 'startSession', repoId: repo, title, prompt: first, workflow, useWorktree, agent })
    closeDialog()
  }
  return (
    <Modal title="New session" footer={<Footer confirm="Start session" disabled={!ready} onConfirm={submit} />}>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Repository">
          <RepoSelect s={s} value={repo} onChange={setRepo} none="No repository (home folder)" />
        </Field>
        <Field label="Workflow">
          <WorkflowSelect s={s} value={workflow} onChange={pickWorkflow} />
        </Field>
      </div>
      <AgentField s={s} value={agent} onChange={setAgent} />
      <Field label="Title (optional)">
        <input className="input input-sm w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="First instruction">
        <textarea
          autoFocus
          className="textarea textarea-sm h-32 w-full"
          placeholder={`Ask ${AGENT_LABEL[agent]} anything…  (Ctrl Enter to start)`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && submit()}
          {...images.box}
        />
        <AttachmentTray images={images} />
      </Field>
      {repo != null && (
        <div>
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <Toggle checked={useWorktree} onChange={setUseWorktree} />
            Work in an isolated worktree on a new branch
          </label>
          {!useWorktree && <p className="faint mt-2 text-xs">Runs in the main checkout. Fine for questions and reviews; avoid edits while other agents work.</p>}
        </div>
      )}
    </Modal>
  )
}

/** One step of a workflow: which agent, on which model and with how much effort. `none` labels the choice of no agent. */
function ProfileField({ s, label, hint, none, value, onChange }: { s: AppState; label: string; hint: string; none: string; value: AgentProfile | null; onChange: (p: AgentProfile | null) => void }) {
  const options: [AgentKind | '', string][] = [['', none], ...agentChoices(s.env, value?.agent ?? 'claude')]
  const pick = (a: AgentKind | '') => onChange(!a ? null : a === value?.agent ? value : { agent: a, model: '', effort: '' })
  const efforts = value ? AGENT_EFFORTS[value.agent] : []
  const usual = value?.agent === 'claude' ? `Settings: ${s.settings.model || 'default'}` : `${AGENT_LABEL[value?.agent ?? 'codex']}'s default`
  return (
    <Field label={label} hint={hint}>
      <Segmented value={value?.agent ?? ''} options={options} onChange={pick} />
      {value && (
        // Gemini runs on the Antigravity CLI's own model and effort.
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          <input className="input input-sm w-full" aria-label={`${label}: model`} list={value.agent === 'claude' ? 'claude-models' : undefined} disabled={value.agent === 'gemini'} placeholder={value.agent === 'gemini' ? "The CLI's own model" : `Model (${usual})`} value={value.model} onChange={(e) => onChange({ ...value, model: e.target.value })} />
          <select className="select select-sm w-full" aria-label={`${label}: effort`} disabled={!efforts.length} value={value.effort} onChange={(e) => onChange({ ...value, effort: e.target.value })}>
            <option value="">Default effort</option>
            {efforts.map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
        </div>
      )}
    </Field>
  )
}

function WorkflowAgents({ s, wf }: { s: AppState; wf: Workflow }) {
  const [coder, setCoder] = useState(wf.coder)
  const [reviewer, setReviewer] = useState(wf.reviewer)
  const [rounds, setRounds] = useState(wf.reviewRounds)
  const save = () => {
    send({ type: 'setWorkflowAgents', key: wf.key, coder, reviewer, reviewRounds: rounds })
    closeDialog()
  }
  return (
    <Modal title={`Agents for ${wf.name}`} footer={<Footer confirm="Save" onConfirm={save} />}>
      <datalist id="claude-models">
        {CLAUDE_MODELS.map((m) => <option key={m} value={m} />)}
      </datalist>
      <ProfileField s={s} label="Does the work" none="Task's choice" value={coder} onChange={setCoder} hint="New tasks in this workflow start with this agent. Lower effort is faster and uses fewer tokens: low suits upkeep, medium most coding." />
      <ProfileField s={s} label="Reviews it" none="No review" value={reviewer} onChange={setReviewer} hint="Reviews the commits before anything is pushed, without changing files. Its findings go back to the first agent until it approves; then the first agent pushes, waits for the checks and lands it." />
      {reviewer && (
        <Field label="Review rounds" hint="When the reviewer still asks for changes after this many reviews, the task stops with its findings and you decide.">
          <input type="number" min={1} max={10} className="input input-sm w-24" value={rounds} onChange={(e) => setRounds(Number(e.target.value))} />
        </Field>
      )}
    </Modal>
  )
}

const EVERY: [number, string][] = [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, 'hour'], [6 * 60, '6 hours'], [24 * 60, 'day']]

function NewScript({ s, repoId }: { s: AppState; repoId: Id }) {
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [every, setEvery] = useState(15)
  const repo = s.repos.find((r) => r.id === repoId)
  const add = () => {
    if (!command.trim()) return
    send({ type: 'addScript', repoId, name, command, everyMinutes: Math.min(REPEAT_MINUTES.max, Math.max(REPEAT_MINUTES.min, every)) })
    closeDialog()
  }
  return (
    <Modal title="New script" footer={<Footer confirm="Add and run" disabled={!command.trim()} onConfirm={add} />}>
      <Field label="Command" hint={`Runs in ${repo?.path ?? 'the repository'} through the shell, now and then every so often, for at most 30 minutes. Agents are not involved: it costs no tokens.`}>
        <input autoFocus className="input input-sm w-full font-mono" placeholder="python scripts\update_branches.py" value={command} onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
      </Field>
      <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
        <Field label="Name (optional)">
          <input className="input input-sm w-full" placeholder="e.g. Rebase open pull requests" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Every">
          <select className="select select-sm w-full" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            {EVERY.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
          </select>
        </Field>
      </div>
      <p className="faint text-xs">A failure shows in Activity and as a notification, with the end of what it printed.</p>
    </Modal>
  )
}

/** `off` leaves that kind alone; `''` is no workflow. */
const OFF = 'off'

function NonStopDialog({ s, repoId }: { s: AppState; repoId: Id }) {
  const now = s.nonStop[repoId]
  const repo = s.repos.find((r) => r.id === repoId)
  const usual = (key: string) => (s.workflows.some((w) => w.key === key) ? key : '')
  const [issues, setIssues] = useState(now ? (now.issues === false ? OFF : now.issues) : usual(WORKFLOW_TRIAGE))
  const [prs, setPrs] = useState(now ? (now.prs === false ? OFF : now.prs) : usual('pr-review'))
  const kind = (v: string) => (v === OFF ? false : v)
  const save = (on: boolean) => {
    send({ type: 'setNonStop', repoId, issues: on ? kind(issues) : false, prs: on ? kind(prs) : false })
    closeDialog()
  }
  const pick = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <select className="select select-sm w-full" value={value} onChange={(e) => set(e.target.value)}>
        <option value={OFF}>Leave alone</option>
        <option value="">No workflow</option>
        {s.workflows.map((w) => <option key={w.key} value={w.key}>{w.name}</option>)}
      </select>
    </Field>
  )
  return (
    <Modal
      title={`Work non-stop on ${repo?.name ?? 'this repository'}`}
      footer={
        <>
          {now && <button className="btn btn-ghost text-error" onClick={() => save(false)}>Stop</button>}
          <Footer confirm={now ? 'Save' : 'Start'} disabled={issues === OFF && prs === OFF} onConfirm={() => save(true)} />
        </>
      }
    >
      <p className="muted text-sm">
        Its open issues and pull requests become tasks that start without approval, as agents free up ({s.settings.maxConcurrent} at a time; raise it in Settings to go faster). Newest and oldest take turns, so new ones are picked up within minutes and the backlog clears too. It goes on until you stop it.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {pick('Issues', issues, setIssues)}
        {pick('Pull requests', prs, setPrs)}
      </div>
      <p className="faint text-xs">An item a task already finished is taken again only when it changes on GitHub. Drafts are left alone. Stopping lets the tasks already started finish.</p>
    </Modal>
  )
}

function BatchTask({ s, d }: { s: AppState; d: Extract<Dialog, { kind: 'batch' }> }) {
  const [workflow, setWorkflow] = useState<string | null>(s.workflows.some((w) => w.key === d.workflow) ? d.workflow : null)
  const numbers = d.numbers.slice(0, BATCH_MAX)
  const what = `${numbers.length} ${d.isPr ? 'pull request' : 'issue'}${numbers.length === 1 ? '' : 's'}`
  const start = () => {
    send({ type: 'batchTask', repoId: d.repoId, numbers, isPr: d.isPr, workflow })
    closeDialog()
  }
  return (
    <Modal title={`One agent for ${what}`} footer={<Footer confirm="Start" disabled={!numbers.length} onConfirm={start} />}>
      <p className="muted text-sm">
        {AGENT_LABEL[coderOf(s, workflow) ?? s.settings.agent]} gets them in one file and works through them in one session: faster, and fewer tokens, than a session each. Those that already have a task are left out.
        {d.numbers.length > BATCH_MAX && ` These are the ${BATCH_MAX} most recently updated of the ${d.numbers.length} listed.`}
      </p>
      <Field label="Workflow" hint="Its directives say what to do with them: triage, fix, review, bring branches up to date…">
        <WorkflowSelect s={s} value={workflow} onChange={setWorkflow} />
      </Field>
    </Modal>
  )
}

/** `initial`: what the box starts with, for a name that is being changed. */
function TextDialog({ title, label, placeholder, confirm, onSubmit, rows = 0, required = true, initial = '', children }: {
  title: string
  label: string
  placeholder?: string
  initial?: string
  confirm: string
  onSubmit: (v: string) => void
  rows?: number
  required?: boolean
  children?: ReactNode
}) {
  const [v, setV] = useState(initial)
  const ok = !required || v.trim().length > 0
  const submit = () => {
    if (!ok) return
    onSubmit(v)
    closeDialog()
  }
  return (
    <Modal title={title} width="w-[500px]" footer={<Footer confirm={confirm} disabled={!ok} onConfirm={submit} />}>
      {children}
      <Field label={label}>
        {rows ? (
          <textarea autoFocus className="textarea textarea-sm w-full" style={{ height: rows * 24 }} placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} />
        ) : (
          <input autoFocus className="input input-sm w-full" placeholder={placeholder} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        )}
      </Field>
    </Modal>
  )
}

const sameSlug = (a: string, b: string | null | undefined) => a.toLowerCase() === b?.toLowerCase()
/** More rows than this are never rendered; searching narrows the list instead. */
const REPO_ROWS = 100

/** Add a repository: pick one from GitHub (it is cloned for you) or use a local checkout. */
function AddRepo({ s, projectId, ...preset }: { s: AppState; projectId: Id | null; source?: RepoSource }) {
  const [source, setSource] = useState<RepoSource>(preset.source ?? 'github')
  const [app, setApp] = useState({ name: '', description: '', github: s.env.gh?.ok === true })
  const appReady = /[a-z0-9]/i.test(app.name) && app.description.trim().length > 0
  const images = useAttachments()
  const createApp = async () => {
    if (!appReady) return
    const description = await images.attachTo(app.description)
    if (description == null) return
    send({ type: 'createApp', ...app, description, projectId })
    go('repos')
    closeDialog()
  }
  const [repos, setRepos] = useState<Loadable<RemoteRepo[]>>({ status: 'loading' })
  const [query, setQuery] = useState('')
  const [owner, setOwner] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const load = () => {
    setRepos({ status: 'loading' })
    window.api.githubRepos().then(
      (value) => setRepos({ status: 'ready', value }),
      (e: Error) => setRepos({ status: 'failed', error: e.message.replace(/^Error invoking remote method '\w+': (Error: )?/, '') }),
    )
  }
  useEffect(load, [])

  const all = repos.status === 'ready' ? repos.value : []
  const owners = useMemo(() => {
    const count = new Map<string, number>()
    for (const r of all) count.set(r.slug.split('/')[0]!, (count.get(r.slug.split('/')[0]!) ?? 0) + 1)
    return [...count].sort((a, b) => b[1] - a[1])
  }, [all])
  // A pasted URL is matched by the owner/name inside it.
  const typed = parseRepoSlug(query)
  const needle = (typed ?? query.trim()).toLowerCase()
  const matches = all.filter((r) => (!owner || r.slug.startsWith(`${owner}/`)) && (!needle || r.slug.toLowerCase().includes(needle) || (r.description?.toLowerCase().includes(needle) ?? false)))
  // Anything typed as owner/name can be cloned even if it isn't in the list (public or newly shared).
  const pasted = typed && !all.some((r) => sameSlug(r.slug, typed)) ? typed : null
  const rows: RemoteRepo[] = [...(pasted ? [{ slug: pasted, description: 'Not in your list. Clone it by name.', isPrivate: false, pushedAt: null, archived: false }] : []), ...matches.slice(0, REPO_ROWS)]
  const busy = (slug: string) => s.repos.some((r) => sameSlug(slug, r.github)) || s.cloning.some((c) => sameSlug(slug, c))
  const selectable = rows.map((r) => r.slug).filter((x) => !busy(x))
  const choice = picked && selectable.includes(picked) ? picked : selectable.length === 1 ? selectable[0]! : null

  const clone = (repo: string | null) => {
    if (!repo) return
    send({ type: 'cloneRepo', repo, projectId })
    go('repos')
    closeDialog()
  }
  const move = (by: number) => {
    if (!selectable.length) return
    const i = choice ? selectable.indexOf(choice) : by > 0 ? -1 : 0
    setPicked(selectable[(i + by + selectable.length) % selectable.length]!)
  }
  const useFolder = async () => {
    const path = await window.api.pickFolder()
    if (!path) return
    send({ type: 'addRepo', path, projectId })
    closeDialog()
  }
  const changeRoot = async () => {
    const cloneRoot = await window.api.pickFolder('Choose where to clone repositories')
    if (cloneRoot) send({ type: 'updateSettings', settings: { cloneRoot } })
  }

  return (
    <Modal
      title={source === 'new' ? 'New app' : 'Add repository'}
      width="w-[640px]"
      footer={
        source === 'github' ? (
          <>
            <div className="mr-auto flex min-w-0 items-center gap-1 text-xs">
              <span className="muted min-w-0 truncate" title={s.cloneRoot}>
                Clones into {s.cloneRoot}
              </span>
              <button className="desktop-only btn btn-ghost btn-xs shrink-0" onClick={() => void changeRoot()}>
                Change
              </button>
            </div>
            <Footer confirm="Clone and add" disabled={!choice} onConfirm={() => clone(choice)} />
          </>
        ) : source === 'new' ? (
          <>
            <span className="muted mr-auto min-w-0 truncate text-xs" title={s.cloneRoot}>
              Created in {s.cloneRoot}
            </span>
            <Footer confirm="Create and build" disabled={!appReady} onConfirm={createApp} />
          </>
        ) : (
          <button className="btn btn-ghost" onClick={closeDialog}>
            Cancel
          </button>
        )
      }
    >
      {/* Choosing a folder needs the computer's own file dialog. */}
      <Segmented value={source} onChange={setSource} options={[['github', 'From GitHub'], ...(REMOTE ? [] : ([['local', 'Local folder']] as [RepoSource, string][])), ['new', 'New app']]} />
      {source === 'new' ? (
        <div className="flex h-[420px] flex-col gap-4">
          <Field label="Name" hint="Also the folder and repository name, in lower case with dashes.">
            <input autoFocus className="input input-sm w-full" placeholder="Recipe Box" value={app.name} onChange={(e) => setApp({ ...app, name: e.target.value })} />
          </Field>
          <Field label="What should it be?">
            <textarea
              className="textarea textarea-sm h-36 w-full"
              placeholder="What the app does, who it is for, the platform or stack if you care, and what the first version must be able to do. (Markdown)"
              value={app.description}
              onChange={(e) => setApp({ ...app, description: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && createApp()}
              {...images.box}
            />
            <AttachmentTray images={images} />
          </Field>
          <div>
            <label className="flex cursor-pointer items-center gap-3 text-sm">
              <Toggle checked={app.github} onChange={(github) => setApp({ ...app, github })} />
              Create a private GitHub repository for it
            </label>
            <p className="faint mt-2 text-xs">
              {app.github ? 'Under your own GitHub account. Claude opens a pull request with the first version.' : 'The app stays on this computer; Claude leaves the first version on a branch for you.'} A task with the New app workflow starts
              right away.
            </p>
          </div>
        </div>
      ) : source === 'local' ? (
        <div className="flex h-[420px] flex-col items-center justify-center gap-4 text-center">
          <p className="muted max-w-sm text-sm">Use a Git checkout that is already on this computer. Nothing is copied or moved; agents work in separate worktrees beside it.</p>
          <button className="btn btn-primary btn-sm" autoFocus onClick={() => void useFolder()}>
            <FolderOpen size={15} /> Choose folder…
          </button>
        </div>
      ) : (
        <div className="flex h-[420px] flex-col gap-3">
          <div
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                move(e.key === 'ArrowDown' ? 1 : -1)
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) clone(choice)
            }}
          >
            <SearchInput value={query} onChange={setQuery} placeholder="Search your repositories, or paste owner/name or a GitHub URL" className="w-full" autoFocus />
          </div>
          {owners.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              <Chip active={!owner} onClick={() => setOwner('')} count={all.length}>All</Chip>
              {owners.map(([o, n]) => (
                <Chip key={o} active={owner === o} onClick={() => setOwner(o)} count={n}>{o}</Chip>
              ))}
            </div>
          )}
          <div role="listbox" aria-label="GitHub repositories" className="scroll-thin -mx-2 min-h-0 flex-1 overflow-y-auto px-2">
            {repos.status === 'loading' ? (
              <div className="grid h-full place-items-center">
                <Spinner label="Loading your repositories from GitHub…" />
              </div>
            ) : repos.status === 'failed' ? (
              <div className="space-y-3">
                <Banner tone="error" action={<button className="btn btn-xs" onClick={load}><RefreshCw size={12} /> Retry</button>}>
                  Could not load your repositories: {repos.error}
                </Banner>
                <p className="muted text-sm">Fleet Pilot uses the GitHub CLI's sign-in. Run <code className="font-mono text-xs">gh auth login</code> in a terminal, then retry. You can still type owner/name above, or use a local folder.</p>
              </div>
            ) : !rows.length ? (
              <p className="muted grid h-full place-items-center text-center text-sm">{all.length ? 'No repository matches. Paste owner/name or a GitHub URL to clone one that is not listed.' : 'Your GitHub account has no repositories yet.'}</p>
            ) : (
              <>
                {rows.map((r) => {
                  const [o, name] = r.slug.split('/')
                  const on = choice === r.slug
                  const taken = busy(r.slug)
                  return (
                    <button
                      key={r.slug}
                      role="option"
                      aria-selected={on}
                      disabled={taken}
                      ref={on ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                      onClick={() => setPicked(r.slug)}
                      onDoubleClick={() => clone(r.slug)}
                      className={`flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left transition-colors ${on ? 'bg-primary/10' : taken ? '' : 'hover:bg-base-content/5'} ${taken ? 'cursor-default opacity-60' : 'cursor-pointer'}`}
                    >
                      <span className={`grid size-4 shrink-0 place-items-center rounded-full border ${on ? 'border-primary bg-primary text-primary-content' : 'border-base-content/20'}`}>{on && <Check size={11} strokeWidth={3} />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-sm">
                          <span className="truncate">
                            <span className="faint">{o}/</span>
                            <span className="font-medium">{name}</span>
                          </span>
                          {r.isPrivate && <Lock size={12} className="faint shrink-0" aria-label="Private" />}
                          {r.archived && <Badge tone="ghost">Archived</Badge>}
                        </span>
                        {r.description && <span className="faint block truncate text-xs">{r.description}</span>}
                      </span>
                      {taken ? <Badge tone="neutral">{s.cloning.some((c) => sameSlug(r.slug, c)) ? 'Cloning…' : 'Added'}</Badge> : r.pushedAt && <span className="faint shrink-0 text-xs">{agoIso(r.pushedAt)}</span>}
                    </button>
                  )
                })}
                {matches.length > REPO_ROWS && <p className="faint px-3 py-2 text-xs">Showing {REPO_ROWS} of {matches.length}. Search to narrow the list.</p>}
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}

function Merge({ s, d }: { s: AppState; d: Extract<Dialog, { kind: 'merge' }> }) {
  const [method, setMethod] = useState<MergeMethod>('squash')
  const [deleteBranch, setDeleteBranch] = useState(true)
  const repo = s.repos.find((r) => r.id === d.repoId)
  return (
    <Modal
      title={`Merge PR #${d.number}`}
      width="w-[500px]"
      footer={
        <Footer
          confirm="Merge pull request"
          danger
          onConfirm={() => {
            send({ type: 'githubWrite', repoId: d.repoId, op: { kind: 'merge', number: d.number, method, deleteBranch } })
            closeDialog()
          }}
        />
      }
    >
      <p className="muted text-sm">
        {repo?.github} · {d.title}
      </p>
      <Banner tone="warning">This merges the pull request on GitHub. It cannot be undone from Fleet Pilot.</Banner>
      <Field label="Merge method">
        <div className="flex flex-col gap-2">
          {(Object.keys(MERGE_METHOD_LABEL) as MergeMethod[]).map((m) => (
            <label key={m} className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="radio" className="radio radio-sm radio-primary" checked={method === m} onChange={() => setMethod(m)} />
              {MERGE_METHOD_LABEL[m]}
            </label>
          ))}
        </div>
      </Field>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="checkbox checkbox-sm" checked={deleteBranch} onChange={(e) => setDeleteBranch(e.target.checked)} />
        Delete the branch after merging
      </label>
    </Modal>
  )
}

const SHORTCUTS: [string, string][] = [
  ['Command palette', 'Ctrl K'],
  ['New task', 'Ctrl N'],
  ['New session', 'Ctrl Shift N'],
  ['Go to page 1–9 of the sidebar', 'Ctrl 1 … Ctrl 9'],
  ['Next / previous session', 'Ctrl Shift ] / ['],
  ['Changes panel', 'Ctrl D'],
  ['Terminal', 'Ctrl J'],
  ['Settings', 'Ctrl ,'],
  ['Show or hide the sidebar', 'Ctrl B'],
  ['Toggle theme', 'Ctrl Shift L'],
  ['Send message', 'Ctrl Enter'],
  ['Save rule', 'Ctrl S'],
  ['Timeline: zoom / pan', 'Ctrl+Wheel / Drag'],
  ['Timeline: select range', 'Shift+Drag'],
  ['Close dialog', 'Esc'],
]

export function Dialogs({ s }: { s: AppState }) {
  const d = useUi((u) => u.dialog)
  if (!d) return null
  switch (d.kind) {
    case 'newTask':
      return <NewTask s={s} repoId={d.repoId} workflow={d.workflow} title={d.title} />
    case 'newSession':
      return <NewSession s={s} repoId={d.repoId} />
    case 'confirm':
      return (
        <Modal
          title={d.title}
          width="w-[460px]"
          footer={
            <Footer
              confirm={d.confirm}
              danger={d.danger}
              onConfirm={() => {
                d.commands.forEach(send)
                closeDialog()
              }}
            />
          }
        >
          <div className="flex gap-3">
            {d.danger && <TriangleAlert size={18} className="mt-0.5 shrink-0 text-error" />}
            <p className="text-sm leading-relaxed">{d.body}</p>
          </div>
        </Modal>
      )
    case 'merge':
      return <Merge s={s} d={d} />
    case 'approve':
      return (
        <TextDialog title={`Approve PR #${d.number}`} label="Review comment (optional)" confirm="Submit approval" rows={4} required={false} onSubmit={(body) => send({ type: 'githubWrite', repoId: d.repoId, op: { kind: 'approve', number: d.number, body } })} />
      )
    case 'comment':
      return (
        <TextDialog title={`Comment on ${d.isPr ? 'PR' : 'issue'} #${d.number}`} label="Comment (Markdown)" confirm="Post comment" rows={6} onSubmit={(body) => send({ type: 'githubWrite', repoId: d.repoId, op: { kind: 'comment', number: d.number, isPr: d.isPr, body } })} />
      )
    case 'close':
      return (
        <TextDialog
          title={`Close ${d.isPr ? 'PR' : 'issue'} #${d.number}`}
          label="Closing comment (optional)"
          confirm={`Close ${d.isPr ? 'PR' : 'issue'}`}
          rows={4}
          required={false}
          onSubmit={(comment) => send({ type: 'githubWrite', repoId: d.repoId, op: d.isPr ? { kind: 'closePr', number: d.number, comment } : { kind: 'closeIssue', number: d.number, comment } })}
        />
      )
    case 'addRepo':
      return <AddRepo s={s} projectId={d.projectId} source={d.source} />
    case 'newProject':
      return <TextDialog title="New project" label="Name" placeholder="e.g. Website" confirm="Create" onSubmit={(name) => send({ type: 'addProject', name })} />
    case 'renameSession':
      return <TextDialog title="Rename session" label="Name" initial={d.title} confirm="Rename" onSubmit={(title) => send({ type: 'renameSession', id: d.id, title })} />
    case 'batch':
      return <BatchTask s={s} d={d} />
    case 'newScript':
      return <NewScript s={s} repoId={d.repoId} />
    case 'nonStop':
      return <NonStopDialog s={s} repoId={d.repoId} />
    case 'messageNonStop': {
      const to = nonStopSessions(s)
      return (
        <TextDialog title="Message all non-stop sessions" label="Message" rows={5} confirm={`Send to ${to.length}`} onSubmit={(text) => to.forEach((x) => send({ type: 'sendMessage', session: x.id, text }))}>
          <p className="muted text-sm">Goes to the {to.length === 1 ? 'session' : `${to.length} sessions`} working on issues and pull requests non-stop. A busy one gets it as soon as it finishes what it is doing. Tasks that start later don't get it: for those, add a rule.</p>
        </TextDialog>
      )
    }
    case 'workflowAgents': {
      const wf = s.workflows.find((w) => w.key === d.key)
      return wf ? <WorkflowAgents s={s} wf={wf} /> : null
    }
    case 'newWorkflow':
      return <TextDialog title="New workflow" label="Name" placeholder="e.g. Release prep" confirm="Create" onSubmit={(name) => send({ type: 'addWorkflow', name, description: '' })} />
    case 'newRule': {
      const where = d.scope === 'global' ? 'every session' : d.scope === 'repo' ? `sessions in ${s.repos.find((r) => r.id === d.repoId)?.name ?? 'this repository'}` : `${s.workflows.find((w) => w.key === d.workflow)?.name ?? 'this workflow'} sessions`
      return (
        <TextDialog title="New rule" label="Name" placeholder="e.g. Testing conventions" confirm="Create" onSubmit={(name) => send({ type: 'addRule', scope: d.scope, repoId: d.repoId, workflow: d.workflow, name, body: '' })}>
          <p className="muted text-sm">Applies to {where}.</p>
        </TextDialog>
      )
    }
    case 'shortcuts':
      return (
        <Modal title="Keyboard shortcuts" width="w-[480px]" footer={<button className="btn btn-primary" onClick={closeDialog}>Done</button>}>
          <div className="grid grid-cols-[1fr_auto] gap-x-8 gap-y-2.5 text-sm">
            {SHORTCUTS.map(([what, keys]) => (
              <div key={what} className="contents">
                <span className="muted">{what}</span>
                <span>
                  <Kbd>{keys}</Kbd>
                </span>
              </div>
            ))}
          </div>
        </Modal>
      )
  }
}
