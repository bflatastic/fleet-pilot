// Layered Markdown rules (global → repository → workflow) with version history and a
// composition preview of exactly what a new session receives.

import { Bot, Check, Eye, Import, Plus, ScrollText, Trash2, Workflow } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type { AppState } from '../../../shared/api'
import type { AgentProfile, Id, Rule, Workflow as Flow } from '../../../shared/model'
import { AGENT_LABEL } from '../../../shared/model'
import { applicableRules, compose, templateVars, VARIABLES } from '../../../shared/rules'
import { RepoSelect, WorkflowSelect } from '../components/Dialogs'
import { ActionButtons, BackButton, Badge, Code, EmptyState, Kbd, PageHeader, Row, Section, Spinner, Toggle } from '../components/ui'
import { ago, dateTime } from '../lib/format'
import { confirmThen, openDialog, send, toast, ui, useUi, type Action } from '../lib/store'

/** `Codex (codex-fast, low)`. */
function profile(p: AgentProfile) {
  const how = [p.model, p.effort].filter(Boolean).join(', ')
  return how ? `${AGENT_LABEL[p.agent]} (${how})` : AGENT_LABEL[p.agent]
}

/** Who works in a workflow and who reviews, in a line; null when neither is set. */
function agents(w: Flow): string | null {
  if (!w.coder && !w.reviewer) return null
  const by = w.coder ? profile(w.coder) : "Task's agent"
  return w.reviewer ? `${by}, reviewed by ${profile(w.reviewer)} (up to ${w.reviewRounds} rounds)` : by
}

/** Deleting a rule: the button in its editor and the line in its right-click menu. */
const deleteRule = (rule: Rule): Action => ({
  label: 'Delete',
  icon: Trash2,
  tone: 'danger',
  run: () => confirmThen(`Delete “${rule.name}”?`, 'The rule and its version history are deleted. Past sessions keep the text they were started with.', 'Delete rule', true, [{ type: 'deleteRule', id: rule.id }]),
})

export function RulesPage({ s }: { s: AppState }) {
  const selected = useUi((u) => u.selection.rule)
  const [preview, setPreview] = useState(false)
  const [dirty, setDirty] = useState(false)
  const rule = s.rules.find((r) => r.id === selected)
  const active = s.rules.filter((r) => r.enabled && r.body.trim()).length
  const pick = (id: Id) => {
    if (id === selected) return
    if (dirty) return toast('warning', 'Save or revert your changes before switching rules')
    setPreview(false)
    ui.set((u) => ({ selection: { ...u.selection, rule: id } }))
  }

  const group = (title: string, list: Rule[], add: () => void, wf?: Flow) => {
    const line = wf && agents(wf)
    return (
      <div key={title} className="mb-4">
        <div className="section-label mb-1 flex items-center gap-1.5 px-3">
          <span className="truncate">{title}</span>
          {wf && (
            <button className="btn btn-ghost btn-xs btn-square ml-auto" title="Agents: who does the work, and who reviews it" onClick={() => openDialog({ kind: 'workflowAgents', key: wf.key })}>
              <Bot size={13} />
            </button>
          )}
          <button className={`btn btn-ghost btn-xs btn-square ${wf ? '' : 'ml-auto'}`} title="New rule here" onClick={add}>
            <Plus size={13} />
          </button>
        </div>
        {line && (
          <button className="faint mb-1 block w-full truncate px-3 text-left text-xs hover:text-base-content" title={line} onClick={() => openDialog({ kind: 'workflowAgents', key: wf.key })}>
            {line}
          </button>
        )}
        {list.map((r) => (
          <Row key={r.id} selected={selected === r.id && !preview} onClick={() => pick(r.id)} className="py-1.5" menu={() => [[deleteRule(r)]]}>
            <span className={`min-w-0 flex-1 truncate text-sm ${!r.enabled || !r.body.trim() ? 'faint' : ''}`}>{r.name}</span>
            <span className="faint shrink-0 font-mono text-[11px]">{!r.enabled ? 'off' : !r.body.trim() ? 'empty' : `v${r.version}`}</span>
          </Row>
        ))}
      </div>
    )
  }

  return (
    <>
      <PageHeader
        title="Rules"
        subtitle={`${active} active rules across global, repository and workflow scopes`}
        actions={
          <>
            <button className="btn btn-sm" onClick={() => openDialog({ kind: 'newWorkflow' })}>
              <Workflow size={15} /> New workflow
            </button>
            <button className={`btn btn-sm ${preview ? 'btn-primary btn-soft' : ''}`} onClick={() => !dirty && setPreview(!preview)}>
              <Eye size={15} /> Preview composition
            </button>
          </>
        }
      />
      {/* On a phone the list and the editor take turns; an open rule takes over the page (`data-detail`). */}
      <div className="flex min-h-0 flex-1 gap-4" data-detail={rule && !preview ? '' : undefined}>
        <nav className={`page-scroll under-header scroll-thin w-72 shrink-0 overflow-y-auto max-md:w-full ${rule || preview ? 'max-md:hidden' : ''}`}>
          {group('Global', s.rules.filter((r) => r.scope === 'global'), () => openDialog({ kind: 'newRule', scope: 'global', repoId: null, workflow: null }))}
          {s.repos.map((repo) => group(repo.name, s.rules.filter((r) => r.scope === 'repo' && r.repoId === repo.id), () => openDialog({ kind: 'newRule', scope: 'repo', repoId: repo.id, workflow: null })))}
          <div className="muted mt-2 mb-2 px-3 text-xs font-semibold">Workflows</div>
          {s.workflows.map((w) => group(w.name, s.rules.filter((r) => r.scope === 'workflow' && r.workflow === w.key), () => openDialog({ kind: 'newRule', scope: 'workflow', repoId: null, workflow: w.key }), w))}
        </nav>
        <section className={`surface scroll-thin min-w-0 flex-1 overflow-y-auto p-6 max-md:p-4 ${rule || preview ? '' : 'max-md:hidden'} ${rule && !preview ? 'max-md:-mx-4 max-md:-mb-6 max-md:rounded-none max-md:border-0' : ''}`}>
          {preview ? (
            <Composition s={s} />
          ) : rule ? (
            <Editor key={rule.id} s={s} rule={rule} onDirty={setDirty} />
          ) : (
            <EmptyState
              icon={ScrollText}
              title="Shape how Claude works"
              body="Rules are Markdown directives appended to each session's system prompt, from global to repository to workflow. Every edit is versioned, and each session records the versions it used."
            />
          )}
        </section>
      </div>
    </>
  )
}

function Editor({ s, rule, onDirty }: { s: AppState; rule: Rule; onDirty: (d: boolean) => void }) {
  const [name, setName] = useState(rule.name)
  const [enabled, setEnabled] = useState(rule.enabled)
  const [body, setBody] = useState(rule.body)
  const [note, setNote] = useState('')
  const [viewing, setViewing] = useState<number | null>(null)
  const dirty = name !== rule.name || enabled !== rule.enabled || body !== rule.body
  const versions = s.ruleVersions[rule.id]
  useEffect(() => onDirty(dirty), [dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])
  useEffect(() => send({ type: 'loadRuleVersions', id: rule.id }), [rule.id, rule.version])

  const save = () => {
    if (!dirty) return
    send({ type: 'saveRule', id: rule.id, name, enabled, body, note })
    setNote('')
  }
  const revert = () => {
    setName(rule.name)
    setEnabled(rule.enabled)
    setBody(rule.body)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const scope =
    rule.scope === 'global'
      ? 'Global · every session'
      : rule.scope === 'repo'
        ? `Repository · ${s.repos.find((r) => r.id === rule.repoId)?.name ?? '?'}`
        : `Workflow · ${s.workflows.find((w) => w.key === rule.workflow)?.name ?? rule.workflow}`

  return (
    <div className="flex min-h-full flex-col">
      <BackButton onClick={() => (dirty ? toast('warning', 'Save or revert your changes first') : ui.set((u) => ({ selection: { ...u.selection, rule: null } })))} />
      <div className="flex items-start gap-3">
        <input className="min-w-0 flex-1 bg-transparent text-xl font-semibold outline-none" value={name} onChange={(e) => setName(e.target.value)} />
        {dirty && <button className="btn btn-ghost btn-sm" onClick={revert}>Revert</button>}
        <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save} title="Ctrl S">
          <Check size={15} /> Save version
        </button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge tone="neutral">{scope}</Badge>
        <span className="faint text-xs">
          v{rule.version} · edited {ago(rule.updatedAt)}
        </span>
        <div className="ml-auto flex items-center gap-3">
          <button
            className="desktop-only btn btn-ghost btn-xs"
            title="Create a rule in this scope from a Markdown file"
            onClick={async () => {
              const path = await window.api.pickFile([{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }])
              if (path) send({ type: 'importRuleFile', path, scope: rule.scope, repoId: rule.repoId, workflow: rule.workflow })
            }}
          >
            <Import size={13} /> Import file…
          </button>
          <ActionButtons small items={[deleteRule(rule)]} />
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            Enabled <Toggle checked={enabled} onChange={setEnabled} />
          </label>
        </div>
      </div>
      {rule.scope === 'repo' && rule.name === 'Imported: CLAUDE.md' && (
        <p className="mt-3 rounded-field bg-info/10 px-3 py-2 text-xs text-info">
          Claude Code already reads CLAUDE.md from the worktree, so this copy starts disabled. Enable it only if you want it repeated in the system prompt.
        </p>
      )}
      <textarea
        className="textarea mt-4 min-h-[360px] w-full flex-1 resize-y font-mono text-[13px] leading-relaxed"
        spellCheck={false}
        placeholder="Write Markdown directives for Claude. Use {{branch}}, {{repo}}, {{task.title}}… for context."
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <input className="input input-sm mt-2 w-full" placeholder="Change note for this version (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <p className="faint mt-1 text-xs">
        <Kbd>Ctrl S</Kbd> saves a new version. Unchanged text never creates one.
      </p>

      <details className="mt-5">
        <summary className="cursor-pointer text-sm font-medium">Template variables</summary>
        <div className="mt-2 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-xs">
          {VARIABLES.map(([k, d]) => (
            <div key={k} className="contents">
              <code className="font-mono text-primary">{`{{${k}}}`}</code>
              <span className="muted">{d}</span>
            </div>
          ))}
        </div>
      </details>

      <Section label="Version history">
        {!versions ? (
          <Spinner label="Loading versions…" />
        ) : (
          <ul className="space-y-1">
            {versions.map((v) => (
              <li key={v.version}>
                <div className="flex items-center gap-3 text-sm">
                  <span className={`font-mono text-xs ${v.version === rule.version ? 'text-primary' : ''}`}>v{v.version}</span>
                  <span className="faint text-xs">{dateTime(v.createdAt)}</span>
                  <span className="muted min-w-0 flex-1 truncate text-xs">{v.note}</span>
                  {v.version !== rule.version && (
                    <button
                      className="btn btn-ghost btn-xs"
                      title="Load into the editor; save to make it the new version"
                      onClick={() => {
                        setBody(v.body)
                        setNote(`Restored v${v.version}`)
                      }}
                    >
                      Restore
                    </button>
                  )}
                  <button className="btn btn-ghost btn-xs" onClick={() => setViewing(viewing === v.version ? null : v.version)}>
                    {viewing === v.version ? 'Hide' : 'View'}
                  </button>
                </div>
                {viewing === v.version && <div className="mt-1 mb-2"><Code>{v.body || '(empty)'}</Code></div>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

function Composition({ s }: { s: AppState }) {
  const [repoId, setRepoId] = useState<Id | null>(null)
  const [workflow, setWorkflow] = useState<string | null>(null)
  const composed = useMemo(() => {
    const repo = s.repos.find((r) => r.id === repoId) ?? null
    return compose(applicableRules(s.rules, repoId, workflow), templateVars(null, repo, 'bug/123-example', '<worktree path>', workflow))
  }, [s.rules, s.repos, repoId, workflow])
  return (
    <div>
      <h2 className="text-xl font-semibold">Composition preview</h2>
      <p className="muted mt-1 text-sm">Exactly what a new session receives as its appended system prompt.</p>
      <div className="mt-4 grid max-w-xl grid-cols-2 gap-3">
        <RepoSelect s={s} value={repoId} onChange={setRepoId} none="No repository" />
        <WorkflowSelect s={s} value={workflow} onChange={setWorkflow} />
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {composed.used.map((r) => (
          <Badge key={r.ruleId} tone="primary">
            {r.name} v{r.version}
          </Badge>
        ))}
      </div>
      <div className="mt-3">{composed.text ? <Code maxHeight={9999}>{composed.text}</Code> : <p className="faint text-sm">No enabled rules with content apply to this combination.</p>}</div>
    </div>
  )
}
