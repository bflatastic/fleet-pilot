// Renders what Claude writes (see shared/markdown.ts) with the app's own elements. Only known
// constructs become elements; everything else stays text, so a transcript can't inject markup.

import { SquareTerminal } from 'lucide-react'
import { Fragment, memo, type ReactNode } from 'react'

import { looksLikeCommand } from '../../../shared/commands'
import { parseMarkdown, type Block, type Inline } from '../../../shared/markdown'
import { typeInTerminal } from '../lib/store'
import { AttachedFile, AttachedImage } from './Attachments'
import { Code } from './ui'

/** Beside a command in a session's message: opens the session's terminal with it typed in, ready for Enter. */
const TypeButton = ({ session, command }: { session: string; command: string }) => (
  <button type="button" className="btn btn-ghost btn-xs btn-square ml-0.5 shrink-0 align-middle text-primary" title="Type this into the session's terminal; it runs when you press Enter there" aria-label={`Type ${command} into the terminal`} onClick={() => typeInTerminal(session, command)}>
    <SquareTerminal size={13} />
  </button>
)

const inline = (nodes: Inline[], terminal?: string): ReactNode =>
  nodes.map((n, i) =>
    typeof n === 'string' ? (
      n
    ) : n.t === 'code' ? (
      <Fragment key={i}>
        <code className="rounded bg-base-content/8 px-1 py-0.5 font-mono text-[0.85em]">{n.text}</code>
        {terminal && looksLikeCommand(n.text) && <TypeButton session={terminal} command={n.text} />}
      </Fragment>
    ) : n.t === 'bold' ? (
      <strong key={i} className="font-semibold">
        {inline(n.children, terminal)}
      </strong>
    ) : n.t === 'italic' ? (
      <em key={i}>{inline(n.children, terminal)}</em>
    ) : n.t === 'image' ? (
      <AttachedImage key={i} name={n.name} />
    ) : n.t === 'file' ? (
      <AttachedFile key={i} name={n.name} label={n.label} />
    ) : (
      // Links open in the default browser (or a new tab on a phone), never inside the app.
      <a
        key={i}
        href={n.href}
        title={n.href}
        className="link link-primary [overflow-wrap:anywhere]"
        onClick={(e) => {
          e.preventDefault()
          window.api.openExternal(n.href)
        }}
      >
        {inline(n.children, terminal)}
      </a>
    ),
  )

function block(b: Block, key: number, terminal?: string): ReactNode {
  switch (b.t) {
    case 'p':
      return (
        <p key={key} className="whitespace-pre-wrap">
          {inline(b.inline, terminal)}
        </p>
      )
    case 'h':
      return (
        <div key={key} role="heading" aria-level={b.level} className={`pt-1 font-semibold ${b.level <= 2 ? 'text-[15px]' : ''}`}>
          {inline(b.inline, terminal)}
        </div>
      )
    case 'code':
      return terminal && looksLikeCommand(b.text.trim()) ? (
        <div key={key} className="flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <Code maxHeight={360}>{b.text}</Code>
          </div>
          <TypeButton session={terminal} command={b.text.trim()} />
        </div>
      ) : (
        <Code key={key} maxHeight={360}>
          {b.text}
        </Code>
      )
    case 'list':
      return (
        <ul key={key} className="space-y-1">
          {b.items.map((item, i) => (
            <li key={i} className="flex gap-2" style={{ paddingLeft: item.depth * 18 }}>
              <span className="faint w-5 shrink-0 text-right tabular-nums" aria-hidden>
                {/\d/.test(item.marker) ? item.marker : '•'}
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{inline(item.inline, terminal)}</span>
            </li>
          ))}
        </ul>
      )
    case 'table':
      return (
        <div key={key} className="scroll-thin overflow-x-auto rounded-field border hairline">
          <table className="table table-sm">
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th key={i}>{inline(c, terminal)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className="align-top">
                      {inline(c, terminal)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'quote':
      return (
        <blockquote key={key} className="muted border-l-2 border-base-content/15 pl-3 whitespace-pre-wrap">
          {inline(b.inline, terminal)}
        </blockquote>
      )
    case 'hr':
      return <hr key={key} className="border-base-content/10" />
  }
}

/**
 * Memoized: a conversation re-renders on every state update, but a message's text never changes.
 * `repo` (`owner/name` on GitHub) turns references like `#2722` into links. `terminal` (a session id)
 * puts a button beside each command that types it into that session's terminal.
 */
export const Markdown = memo(function Markdown({ children, className = '', repo, terminal }: { children: string; className?: string; repo?: string | null; terminal?: string }) {
  const blocks = parseMarkdown(children, repo ? `https://github.com/${repo}/issues/` : undefined)
  return <div className={`space-y-2.5 text-sm leading-relaxed break-words select-text ${className}`}>{blocks.map((b, i) => block(b, i, terminal))}</div>
})
