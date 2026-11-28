// Modal dialogs: creation forms, confirmations and GitHub write approvals.

import { TriangleAlert, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import type { AppState } from '../../../shared/api'
import { MERGE_METHOD_LABEL, type MergeMethod } from '../../../shared/github'
import type { Id } from '../../../shared/model'
import { isTerminal } from '../../../shared/model'
import { priorityLabel } from '../lib/format'
import { closeDialog, send, useUi, type Dialog } from '../lib/store'
import { Banner, Kbd, Toggle } from './ui'

function Modal({ title, children, footer, width = 'w-[560px]' }: { title: string; children: ReactNode; footer: ReactNode; width?: string }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && closeDialog()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
  return (
    <div className="modal modal-open" onMouseDown={(e) => e.target === e.currentTarget && closeDialog()}>
      <div className={`modal-box ${width} max-w-[calc(100vw-2rem)] border hairline p-6 shadow-2xl`}>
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

function NewTask({ s, repoId }: { s: AppState; repoId?: Id | null }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [repo, setRepo] = useState<Id | null>(repoId ?? (s.repos.length === 1 ? s.repos[0].id : null))
  const [workflow, setWorkflow] = useState<string | null>(null)
  const [priority, setPriority] = useState(1)
  const [approved, setApproved] = useState(false)
  const [dependsOn, setDependsOn] = useState<Id[]>([])
  const valid = title.trim() && repo != null
  const submit = () => {
    if (!valid) return
    send({ type: 'createTask', task: { title, description, repoId: repo, workflow, priority, source: 'manual', sourceNumber: null, sourceUrl: null, approved, dependsOn } })
    closeDialog()
  }
  const candidates = s.tasks.filter((t) => !isTerminal(t.status)).slice(-12)
  return (
    <Modal title="New task" footer={<Footer confirm="Create task" disabled={!valid} onConfirm={submit} />}>
      <Field label="Title">
        <input autoFocus className="input input-sm w-full" placeholder="What should Claude do?" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </Field>
      <div className="grid grid-cols-[2fr_1.5fr_1fr] gap-3">
        <Field label="Repository">
          <RepoSelect s={s} value={repo} onChange={setRepo} />
        </Field>
        <Field label="Workflow">
          <WorkflowSelect s={s} value={workflow} onChange={setWorkflow} />
        </Field>
        <Field label="Priority">
          <PrioritySelect value={priority} onChange={setPriority} />
        </Field>
      </div>
      <Field label="Instructions">
        <textarea className="textarea textarea-sm h-36 w-full" placeholder="Context, acceptance criteria, links… (Markdown)" value={description} onChange={(e) => setDescription(e.target.value)} />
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
  const submit = () => {
    if (!prompt.trim()) return
    send({ type: 'startSession', repoId: repo, title, prompt, workflow, useWorktree })
    closeDialog()
  }
  return (
    <Modal title="New session" footer={<Footer confirm="Start session" disabled={!prompt.trim()} onConfirm={submit} />}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Repository">
          <RepoSelect s={s} value={repo} onChange={setRepo} none="No repository (home folder)" />
        </Field>
        <Field label="Workflow">
          <WorkflowSelect s={s} value={workflow} onChange={setWorkflow} />
        </Field>
      </div>
      <Field label="Title (optional)">
        <input className="input input-sm w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="First instruction">
        <textarea
          autoFocus
          className="textarea textarea-sm h-32 w-full"
          placeholder="Ask Claude anything…  (Ctrl Enter to start)"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && submit()}
        />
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

function TextDialog({ title, label, placeholder, confirm, onSubmit, rows = 0, required = true, children }: {
  title: string
  label: string
  placeholder?: string
  confirm: string
  onSubmit: (v: string) => void
  rows?: number
  required?: boolean
  children?: ReactNode
}) {
  const [v, setV] = useState('')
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
      <Banner tone="warning">This merges the pull request on GitHub. It cannot be undone from Craft Pilot.</Banner>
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
  ['Go to page 1–10', 'Ctrl 1 … Ctrl 0'],
  ['Settings', 'Ctrl ,'],
  ['Toggle sidebar', 'Ctrl B'],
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
      return <NewTask s={s} repoId={d.repoId} />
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
    case 'newProject':
      return <TextDialog title="New project" label="Name" placeholder="e.g. Website" confirm="Create" onSubmit={(name) => send({ type: 'addProject', name })} />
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
