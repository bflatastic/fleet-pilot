// Renders what Claude writes (see shared/markdown.ts) with the app's own elements. Only known
// constructs become elements; everything else stays text, so a transcript can't inject markup.

import { memo, type ReactNode } from 'react'

import { parseMarkdown, type Block, type Inline } from '../../../shared/markdown'
import { AttachedImage } from './Attachments'
import { Code } from './ui'

const inline = (nodes: Inline[]): ReactNode =>
  nodes.map((n, i) =>
    typeof n === 'string' ? (
      n
    ) : n.t === 'code' ? (
      <code key={i} className="rounded bg-base-content/8 px-1 py-0.5 font-mono text-[0.85em]">
        {n.text}
      </code>
    ) : n.t === 'bold' ? (
      <strong key={i} className="font-semibold">
        {inline(n.children)}
      </strong>
    ) : n.t === 'italic' ? (
      <em key={i}>{inline(n.children)}</em>
    ) : n.t === 'image' ? (
      <AttachedImage key={i} name={n.name} />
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
        {inline(n.children)}
      </a>
    ),
  )

function block(b: Block, key: number): ReactNode {
  switch (b.t) {
    case 'p':
      return (
        <p key={key} className="whitespace-pre-wrap">
          {inline(b.inline)}
        </p>
      )
    case 'h':
      return (
        <div key={key} role="heading" aria-level={b.level} className={`pt-1 font-semibold ${b.level <= 2 ? 'text-[15px]' : ''}`}>
          {inline(b.inline)}
        </div>
      )
    case 'code':
      return (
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
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{inline(item.inline)}</span>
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
                  <th key={i}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j} className="align-top">
                      {inline(c)}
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
          {inline(b.inline)}
        </blockquote>
      )
    case 'hr':
      return <hr key={key} className="border-base-content/10" />
  }
}

/**
 * Memoized: a conversation re-renders on every state update, but a message's text never changes.
 * `repo` (`owner/name` on GitHub) turns references like `#2722` into links.
 */
export const Markdown = memo(function Markdown({ children, className = '', repo }: { children: string; className?: string; repo?: string | null }) {
  const blocks = parseMarkdown(children, repo ? `https://github.com/${repo}/issues/` : undefined)
  return <div className={`space-y-2.5 text-sm leading-relaxed break-words select-text ${className}`}>{blocks.map(block)}</div>
})
