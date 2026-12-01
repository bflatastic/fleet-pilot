// A small Markdown reader for what Claude writes in a conversation: headings, lists, tables, code,
// quotes, and inline bold, italic, code and links. It produces plain data; the renderer turns that
// into elements, so nothing from a transcript is ever injected as HTML. Anything it doesn't know
// stays as text.

import { FILE_MARK, IMAGE_MARK } from './attachments'

export type Inline =
  | string
  | { t: 'code'; text: string }
  | { t: 'bold'; children: Inline[] }
  | { t: 'italic'; children: Inline[] }
  | { t: 'link'; href: string; children: Inline[] }
  /** An image the developer attached (see shared/attachments.ts). Other images stay text. */
  | { t: 'image'; name: string }
  /** A file the developer attached, by the name it was attached with. */
  | { t: 'file'; name: string; label: string }

export type Block =
  | { t: 'p'; inline: Inline[] }
  | { t: 'h'; level: number; inline: Inline[] }
  | { t: 'code'; lang: string; text: string }
  /** Items are flat; `depth` is the nesting level and `marker` the bullet or number as written. */
  | { t: 'list'; items: { depth: number; marker: string; inline: Inline[] }[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'quote'; inline: Inline[] }
  | { t: 'hr' }

// Code first, so nothing inside it is read as formatting. Italic needs a non-space after the
// star, so `2 * 3 * 4` stays as it is. Underscores are left alone: snake_case is far more common.
// The seventh alternative is an issue or pull request reference: `#2722`, not part of a word or
// path. The last two are an attached image and an attached file.
const INLINE = new RegExp(`${/`([^`\n]+)`|\*\*(?=\S)([^\n]*?\S)\*\*|\*(?=[^\s*])([^*\n]*?[^\s*])\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"'`)\]]+)|(?<![\w/&#])#(\d{1,7})\b/.source}|${IMAGE_MARK}|${FILE_MARK}`, 'g')

/**
 * `issues`: where `#123` leads, e.g. `https://github.com/owner/name/issues/` (GitHub sends a pull
 * request's number on to the pull request). Without it such references stay text.
 */
export function parseInline(text: string, issues?: string): Inline[] {
  const out: Inline[] = []
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    if (m[7] != null && !issues) continue
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1] != null) out.push({ t: 'code', text: m[1] })
    else if (m[2] != null) out.push({ t: 'bold', children: parseInline(m[2], issues) })
    else if (m[3] != null) out.push({ t: 'italic', children: parseInline(m[3], issues) })
    else if (m[4] != null) out.push({ t: 'link', href: m[5]!, children: parseInline(m[4]) })
    else if (m[7] != null) out.push({ t: 'link', href: issues + m[7], children: [m[0]] })
    else if (m[8] != null) out.push({ t: 'image', name: m[8] })
    else if (m[10] != null) out.push({ t: 'file', name: m[10], label: m[9]! })
    else {
      // A bare URL: sentence punctuation after it is not part of the address.
      const url = m[6]!.replace(/[.,;:!?]+$/, '')
      out.push({ t: 'link', href: url, children: [url] })
      if (url.length < m[6]!.length) out.push(m[6]!.slice(url.length))
    }
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

const cells = (line: string, inline: (text: string) => Inline[]) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => inline(c.trim()))

export function parseMarkdown(text: string, issues?: string): Block[] {
  const inline = (t: string) => parseInline(t, issues)
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let para: string[] = []
  const flush = () => {
    if (para.length) blocks.push({ t: 'p', inline: inline(para.join('\n')) })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      // An unclosed fence (a message cut short) runs to the end.
      for (i++; i < lines.length && !(lines[i]!.trim().startsWith(fence[1]!) && FENCE.test(lines[i]!)); i++) body.push(lines[i]!)
      blocks.push({ t: 'code', lang: fence[2]!, text: body.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      blocks.push({ t: 'h', level: heading[1]!.length, inline: inline(heading[2]!) })
      continue
    }
    if (RULE.test(line)) {
      flush()
      blocks.push({ t: 'hr' })
      continue
    }
    if (line.includes('|') && TABLE_SEP.test(lines[i + 1] ?? '') && lines[i + 1]!.includes('|')) {
      flush()
      const head = cells(line, inline)
      const rows: Inline[][][] = []
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(cells(lines[i]!, inline))
      i--
      blocks.push({ t: 'table', head, rows })
      continue
    }
    if (ITEM.test(line)) {
      flush()
      const items: { depth: number; marker: string; text: string }[] = []
      for (; i < lines.length; i++) {
        const item = ITEM.exec(lines[i]!)
        if (item) items.push({ depth: Math.floor(item[1]!.replace(/\t/g, '  ').length / 2), marker: item[2]!, text: item[3]! })
        // An indented line continues the item above it.
        else if (lines[i]!.trim() && /^\s/.test(lines[i]!)) items.at(-1)!.text += `\n${lines[i]!.trim()}`
        else break
      }
      i--
      // Depth is relative to the least indented item, so a list that is itself indented starts at 0.
      const base = Math.min(...items.map((x) => x.depth))
      blocks.push({ t: 'list', items: items.map((x) => ({ depth: x.depth - base, marker: x.marker, inline: inline(x.text) })) })
      continue
    }
    if (/^\s*>/.test(line)) {
      flush()
      const quote: string[] = []
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) quote.push(lines[i]!.replace(/^\s*>\s?/, ''))
      i--
      blocks.push({ t: 'quote', inline: inline(quote.join('\n')) })
      continue
    }
    para.push(line)
  }
  flush()
  return blocks
}
