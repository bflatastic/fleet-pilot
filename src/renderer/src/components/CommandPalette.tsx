// Ctrl+K palette: fuzzy search over actions, pages, tasks, sessions, repositories, issues and PRs,
// and a search of what was said in any conversation.

import { ArrowDown, ArrowUp, FolderGit2, GitPullRequest, Keyboard, ListTodo, MessageSquare, MessagesSquare, Moon, PanelBottom, PanelLeftClose, PanelRight, Pause, Play, Plus, RefreshCw, Search, Sparkles, SquareTerminal, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { AppState, SearchHit } from '../../../shared/api'
import { SESSION_STATUS_LABEL, TASK_STATUS_LABEL } from '../../../shared/model'
import { PAGE_META } from '../lib/pages'
import { fuzzyScore } from '../lib/format'
import { FLEET, go, openDialog, openGithub, openRepo, openRepoId, openSession, openTask, send, stepThrough, toggleSide, toggleTerminal, ui, useUi } from '../lib/store'
import { Kbd } from './ui'

interface Item {
  icon: LucideIcon
  title: string
  hint: string
  kind: string
  run: () => void
}

function items(s: AppState): Item[] {
  const out: Item[] = [
    { icon: Plus, title: 'New task', hint: 'Ctrl N', kind: 'Action', run: () => openDialog({ kind: 'newTask' }) },
    { icon: SquareTerminal, title: 'New session', hint: 'Ctrl Shift N', kind: 'Action', run: () => openDialog({ kind: 'newSession', repoId: openRepoId() }) },
    { icon: FolderGit2, title: 'Add repository…', hint: '', kind: 'Action', run: () => openDialog({ kind: 'addRepo', projectId: null }) },
    { icon: Sparkles, title: 'New app…', hint: '', kind: 'Action', run: () => openDialog({ kind: 'addRepo', projectId: null, source: 'new' }) },
    { icon: RefreshCw, title: 'Refresh GitHub', hint: '', kind: 'Action', run: () => send({ type: 'refreshGithub', repoId: null }) },
    s.settings.schedulerPaused
      ? { icon: Play, title: 'Resume queue', hint: '', kind: 'Action', run: () => send({ type: 'setSchedulerPaused', paused: false }) }
      : { icon: Pause, title: 'Pause queue', hint: '', kind: 'Action', run: () => send({ type: 'setSchedulerPaused', paused: true }) },
    {
      icon: Moon,
      title: 'Toggle theme',
      hint: 'Ctrl Shift L',
      kind: 'Action',
      run: () => send({ type: 'updateSettings', settings: { theme: document.documentElement.dataset.theme === 'fleet-light' ? 'dark' : 'light' } }),
    },
    { icon: PanelLeftClose, title: 'Toggle sidebar', hint: 'Ctrl B', kind: 'Action', run: () => ui.set((u) => ({ sidebarCollapsed: !u.sidebarCollapsed })) },
    { icon: PanelRight, title: 'Toggle changes panel', hint: 'Ctrl D', kind: 'Action', run: () => toggleSide() },
    { icon: PanelBottom, title: 'Toggle terminal', hint: 'Ctrl J', kind: 'Action', run: toggleTerminal },
    { icon: ArrowDown, title: 'Next session', hint: 'Ctrl Shift ]', kind: 'Action', run: () => stepThrough(1) },
    { icon: ArrowUp, title: 'Previous session', hint: 'Ctrl Shift [', kind: 'Action', run: () => stepThrough(-1) },
    { icon: Keyboard, title: 'Keyboard shortcuts', hint: 'F1', kind: 'Action', run: () => openDialog({ kind: 'shortcuts' }) },
  ]
  FLEET.forEach((p, i) => out.push({ icon: PAGE_META[p].icon, title: `Go to ${PAGE_META[p].label}`, hint: `Ctrl ${i + 1}`, kind: 'Page', run: () => go(p) }))
  for (const t of s.tasks.slice(-200).reverse()) out.push({ icon: ListTodo, title: `#${t.id} ${t.title}`, hint: TASK_STATUS_LABEL[t.status], kind: 'Task', run: () => openTask(t.id) })
  for (const x of s.sessions.filter((x) => !x.archived).slice(0, 60)) out.push({ icon: SquareTerminal, title: x.title, hint: SESSION_STATUS_LABEL[x.status], kind: 'Session', run: () => openSession(x.id) })
  for (const r of s.repos) out.push({ icon: FolderGit2, title: r.name, hint: r.github ?? '', kind: 'Repository', run: () => openRepo(r.id) })
  for (const [rid, g] of Object.entries(s.github)) {
    const repo = s.repos.find((r) => r.id === Number(rid))?.name ?? ''
    for (const pr of g.prs) out.push({ icon: GitPullRequest, title: `#${pr.number} ${pr.title}`, hint: repo, kind: 'Pull request', run: () => openGithub(Number(rid), pr.number, true) })
    for (const i of g.issues) out.push({ icon: MessageSquare, title: `#${i.number} ${i.title}`, hint: repo, kind: 'Issue', run: () => openGithub(Number(rid), i.number, false) })
  }
  return out
}

export function CommandPalette({ s }: { s: AppState }) {
  const open = useUi((u) => u.palette)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const all = useMemo(() => (open ? items(s) : []), [open, s])
  // Messages that contain what is typed, asked for once typing pauses.
  const [found, setFound] = useState<{ query: string; hits: SearchHit[] }>({ query: '', hits: [] })
  const ranked = useMemo(() => {
    const scored = all.map((it) => [fuzzyScore(query, `${it.title} ${it.kind}`), it] as const).filter((x): x is [number, Item] => x[0] != null)
    if (query) scored.sort((a, b) => b[0] - a[0])
    const messages = (found.query === query.trim() ? found.hits : []).map((h): Item => {
      const session = s.sessions.find((x) => x.id === h.session)
      return { icon: MessagesSquare, title: h.snippet, hint: session?.title ?? '', kind: h.mine ? 'You said' : 'Message', run: () => openSession(h.session, h.entry) }
    })
    return [...scored.slice(0, 50).map(([, it]) => it), ...messages]
  }, [all, query, found, s.sessions])

  useEffect(() => {
    const q = query.trim()
    if (!open || q.length < 3) return
    let alive = true
    const timer = setTimeout(() => void window.api.search(q).then((hits) => alive && setFound({ query: q, hits }), () => {}), 200)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [open, query])

  useEffect(() => {
    if (open) {
      setQuery('')
      setSel(0)
    }
  }, [open])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  if (!open) return null
  const close = () => ui.set({ palette: false })
  const run = (it: Item | undefined) => {
    if (!it) return
    close()
    it.run()
  }
  return (
    <div className="modal modal-open items-start pt-[12vh]" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal-box w-[640px] max-w-[calc(100vw-2rem)] overflow-hidden border hairline p-0 shadow-2xl">
        <label className="flex items-center gap-3 border-b hairline px-4 py-3">
          <Search size={17} className="opacity-50" />
          <input
            autoFocus
            className="w-full bg-transparent text-base outline-none placeholder:text-faint"
            placeholder="Type a command, task, session or PR, or words from a conversation…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setSel(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel((i) => Math.min(i + 1, ranked.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') run(ranked[sel])
              else if (e.key === 'Escape') close()
            }}
          />
        </label>
        <div ref={list} className="scroll-thin max-h-[420px] overflow-y-auto p-2">
          {!ranked.length && <div className="muted py-10 text-center text-sm">No matches</div>}
          {ranked.map((it, i) => (
            <button
              key={`${it.kind}-${it.title}-${i}`}
              data-i={i}
              onMouseMove={() => setSel(i)}
              onClick={() => run(it)}
              className={`flex w-full items-center gap-3 rounded-field px-3 py-2 text-left text-sm ${i === sel ? 'bg-base-content/8' : ''}`}
            >
              <it.icon size={15} className={i === sel ? 'text-primary' : 'opacity-60'} />
              <span className="min-w-0 flex-1 truncate">{it.title}</span>
              <span className="faint max-w-[45%] shrink-0 truncate text-xs">{[it.hint, it.kind].filter(Boolean).join(' · ')}</span>
            </button>
          ))}
        </div>
        <div className="faint flex gap-4 border-t hairline px-4 py-2 text-xs">
          <span>
            <Kbd>↑↓</Kbd> navigate
          </span>
          <span>
            <Kbd>Enter</Kbd> run
          </span>
          <span>
            <Kbd>Esc</Kbd> close
          </span>
        </div>
      </div>
    </div>
  )
}
