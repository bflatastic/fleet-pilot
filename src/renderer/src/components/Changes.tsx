// Diffs to read: what a session changed in its folder (the Changes tab, where lines can be
// commented on and the comments sent to the agent), and what a pull request changes.

import { ChevronRight, MessageSquarePlus, RefreshCw, Send, X } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Changes, ChangeScope, Loadable } from '../../../shared/api'
import { parseDiff, reviewMessage, type DiffFile, type DiffLine, type ReviewComment } from '../../../shared/diff'
import type { Id, Session } from '../../../shared/model'
import { AGENT_LABEL } from '../../../shared/model'
import { send } from '../lib/store'
import { Badge, Banner, Segmented, Spinner, type Tone } from './ui'

/** A file with more lines than this starts folded, and so does everything in a change of very many files. */
const LONG_FILE = 400
const MANY_FILES = 40

const STATUS: Record<DiffFile['status'], [label: string, tone: Tone] | null> = { added: ['New', 'success'], deleted: ['Deleted', 'error'], renamed: ['Renamed', 'info'], modified: null }
const ROW: Record<DiffLine['kind'], string> = { add: 'bg-success/10', del: 'bg-error/10', same: '' }
const SIGN: Record<DiffLine['kind'], string> = { add: '+', del: '-', same: ' ' }

interface Loaded {
  against: string
  truncated: boolean
  files: DiffFile[]
}

/** Comments on lines, by line; without them a diff is only read. */
interface Commenting {
  made: Map<string, ReviewComment>
  /** Null takes the comment off again. */
  set(key: string, comment: ReviewComment | null): void
}

/** A comment is on a file's line as numbered after the change, or before it for a removed line. */
const lineOf = (l: DiffLine) => l.new ?? l.old ?? 0
const keyOf = (path: string, l: DiffLine) => `${path}:${l.kind === 'del' ? 'old' : 'new'}:${lineOf(l)}`

function FileDiff({ file, open, onToggle, commenting }: { file: DiffFile; open: boolean; onToggle: () => void; commenting?: Commenting }) {
  // The line being commented on, and what is typed for it.
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null)
  const status = STATUS[file.status]
  return (
    <div className="overflow-hidden rounded-field border hairline">
      <button className="flex w-full min-w-0 items-center gap-2 bg-base-content/4 px-2.5 py-1.5 text-left text-xs" aria-expanded={open} onClick={onToggle}>
        <ChevronRight size={13} className={`faint shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className="min-w-0 flex-1 truncate font-mono" title={file.from ? `${file.from} → ${file.path}` : file.path}>
          {file.path}
        </span>
        {status && <Badge tone={status[1]}>{status[0]}</Badge>}
        <span className="shrink-0 tabular-nums">
          <span className="text-success">+{file.additions}</span> <span className="text-error">−{file.deletions}</span>
        </span>
      </button>
      {open &&
        (file.binary ? (
          <p className="faint px-3 py-2 text-xs">A binary file: no lines to show.</p>
        ) : (
          <div className="scroll-thin overflow-x-auto font-mono text-xs leading-5">
            {/* As wide as its longest line, so the colour of a row reaches the end of every line. */}
            <div className="w-max min-w-full">
              {file.hunks.map((h, i) => (
                <div key={i}>
                  <div className="faint bg-base-content/4 px-2 select-none">{h.header}</div>
                  {h.lines.map((l, j) => {
                    const key = keyOf(file.path, l)
                    const made = commenting?.made.get(key)
                    return (
                      <div key={j}>
                        <div className={`group flex ${ROW[l.kind]}`}>
                          <span className="faint w-10 shrink-0 pr-1 text-right select-none">{l.old ?? ''}</span>
                          <span className="faint w-10 shrink-0 pr-1 text-right select-none">{l.new ?? ''}</span>
                          {commenting && (
                            <button
                              className="w-5 shrink-0 text-primary opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60"
                              title="Comment on this line"
                              aria-label={`Comment on line ${lineOf(l)} of ${file.path}`}
                              onClick={() => setDraft({ key, text: made?.text ?? '' })}
                            >
                              <MessageSquarePlus size={12} className="inline" />
                            </button>
                          )}
                          <span className={`w-3 shrink-0 select-none ${commenting ? '' : 'ml-1'}`}>{SIGN[l.kind]}</span>
                          <span className="pr-3 whitespace-pre select-text">{l.text}</span>
                        </div>
                        {commenting && draft?.key === key ? (
                          <form
                            className="sticky left-0 flex w-[min(36rem,calc(100vw-4rem))] items-start gap-1 p-2 font-sans"
                            onSubmit={(e) => {
                              e.preventDefault()
                              commenting.set(key, draft.text.trim() ? { path: file.path, line: lineOf(l), quote: l.text, text: draft.text } : null)
                              setDraft(null)
                            }}
                          >
                            <textarea autoFocus className="textarea textarea-sm min-h-16 flex-1" aria-label="Comment" placeholder="What should change here?" value={draft.text} onChange={(e) => setDraft({ key, text: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.currentTarget.form?.requestSubmit()} />
                            <button className="btn btn-primary btn-sm">Add</button>
                            <button type="button" className="btn btn-ghost btn-sm btn-square" aria-label="Cancel" onClick={() => setDraft(null)}>
                              <X size={14} />
                            </button>
                          </form>
                        ) : (
                          made && (
                            <div className="sticky left-0 flex w-[min(36rem,calc(100vw-4rem))] items-start gap-2 border-l-2 border-primary bg-primary/8 px-3 py-1.5 font-sans whitespace-pre-wrap">
                              <span className="min-w-0 flex-1">{made.text}</span>
                              <button className="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Remove comment" title="Remove comment" onClick={() => commenting!.set(key, null)}>
                                <X size={12} />
                              </button>
                            </div>
                          )
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        ))}
    </div>
  )
}

/** A change, read once and again whenever `again` changes; it is parsed here, where it is shown. */
function useChanges(read: () => Promise<Changes>, again: unknown[]): Loadable<Loaded> {
  const [loaded, setLoaded] = useState<Loadable<Loaded>>({ status: 'loading' })
  useEffect(() => {
    let alive = true
    setLoaded({ status: 'loading' })
    read().then(
      (c) => alive && setLoaded({ status: 'ready', value: { against: c.against, truncated: c.truncated, files: parseDiff(c.diff) } }),
      (e: Error) => alive && setLoaded({ status: 'failed', error: e.message.replace(/^Error invoking remote method '[\w:]+': (Error: )?/, '') }),
    )
    return () => {
      alive = false
    }
    // `read` is new on every render; what it reads is named by `again`.
  }, again)
  return loaded
}

const totals = (files: DiffFile[]) => (
  <>
    {files.length === 1 ? '1 file' : `${files.length} files`} · <span className="text-success">+{files.reduce((n, f) => n + f.additions, 0)}</span> <span className="text-error">−{files.reduce((n, f) => n + f.deletions, 0)}</span>
  </>
)

/** The files of a change, each to fold open and shut. `empty`: what to say when there are none. */
function DiffFiles({ loaded, empty, commenting }: { loaded: Loadable<Loaded>; empty: string; commenting?: Commenting }) {
  // Files whose fold was switched from how they start.
  const [toggled, setToggled] = useState<Set<string>>(new Set())
  if (loaded.status === 'loading') return <Spinner label="Reading the changes…" />
  if (loaded.status === 'failed') return <Banner tone="error">{loaded.error}</Banner>
  const { files, truncated } = loaded.value
  const startsOpen = (f: DiffFile) => files.length <= MANY_FILES && f.additions + f.deletions <= LONG_FILE
  return (
    <>
      {truncated && <Banner tone="warning">This change is very large: only the first part is shown.</Banner>}
      {!files.length && <p className="muted text-sm">{empty}</p>}
      {files.map((f) => (
        <FileDiff key={f.path} file={f} open={startsOpen(f) !== toggled.has(f.path)} onToggle={() => setToggled((cur) => new Set(cur.has(f.path) ? [...cur].filter((p) => p !== f.path) : [...cur, f.path]))} commenting={commenting} />
      ))}
    </>
  )
}

/** The Changes tab of a session. `onSent`: the comments went to the agent as a message. */
export function SessionChanges({ x, onSent }: { x: Session; onSent: () => void }) {
  const [scope, setScope] = useState<ChangeScope>('all')
  const [round, setRound] = useState(0)
  const [comments, setComments] = useState<Map<string, ReviewComment>>(new Map())
  const loaded = useChanges(() => window.api.changes(x.id, scope), [x.id, scope, round])
  const commenting: Commenting = {
    made: comments,
    set: (key, c) =>
      setComments((cur) => {
        const next = new Map(cur)
        if (c) next.set(key, c)
        else next.delete(key)
        return next
      }),
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented<ChangeScope> value={scope} onChange={setScope} options={[['all', 'All changes'], ['uncommitted', 'Uncommitted']]} />
        {loaded.status === 'ready' && (
          <span className="faint min-w-0 flex-1 truncate text-xs tabular-nums">
            {totals(loaded.value.files)} against {loaded.value.against}
          </span>
        )}
        <button className="btn btn-ghost btn-xs ml-auto shrink-0" title="Read the changes again" onClick={() => setRound(round + 1)}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>
      <div className="scroll-thin min-h-40 flex-1 space-y-2 overflow-y-auto pr-1">
        <DiffFiles loaded={loaded} empty={scope === 'all' ? 'No changes yet.' : 'Everything is committed.'} commenting={commenting} />
      </div>
      {comments.size > 0 && (
        <div className="mt-2 flex items-center gap-2 rounded-box border border-primary/30 bg-primary/8 px-3 py-2">
          <span className="min-w-0 flex-1 text-sm">{comments.size === 1 ? '1 comment' : `${comments.size} comments`} to send</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setComments(new Map())}>
            Discard
          </button>
          <button
            className="btn btn-primary btn-sm"
            onClick={() => {
              send({ type: 'sendMessage', session: x.id, text: reviewMessage([...comments.values()]) })
              setComments(new Map())
              onSent()
            }}
          >
            <Send size={14} /> Send to {AGENT_LABEL[x.agent]}
          </button>
        </div>
      )}
    </div>
  )
}

/** What a pull request changes, read from GitHub when this is first shown. */
export function PullRequestChanges({ repoId, number }: { repoId: Id; number: number }) {
  const loaded = useChanges(() => window.api.prDiff(repoId, number), [repoId, number])
  return (
    <div className="space-y-2">
      <DiffFiles loaded={loaded} empty="This pull request changes no files." />
    </div>
  )
}
