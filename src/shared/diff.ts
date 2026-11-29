// Reads git's unified diff into files, hunks and numbered lines, for the Changes tab of a session.

export interface DiffLine {
  kind: 'add' | 'del' | 'same'
  text: string
  /** Line numbers before and after the change; null on the side the line is not on. */
  old: number | null
  new: number | null
}

export interface DiffHunk {
  header: string
  lines: DiffLine[]
}

export interface DiffFile {
  path: string
  /** The earlier path of a renamed file. */
  from: string | null
  status: 'added' | 'deleted' | 'renamed' | 'modified'
  /** Git shows no lines for a binary file. */
  binary: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
}

/** `a/src/x.ts` or `b/src/x.ts` as git prints a side of a diff; null for `/dev/null`. */
const side = (s: string) => {
  const p = s.replace(/\t.*$/, '').replace(/^"(.*)"$/, '$1')
  return p === '/dev/null' ? null : p.replace(/^[ab]\//, '')
}

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let file: DiffFile | null = null
  let hunk: DiffHunk | null = null
  let [old, now] = [0, 0]
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      // The paths on this line are a fallback: the `---`/`+++` and rename lines that follow are exact.
      const named = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(line)
      file = { path: named?.[2] ?? '', from: null, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] }
      files.push(file)
      hunk = null
    } else if (!file) continue
    else if (hunk && (line[0] === '+' || line[0] === '-' || line[0] === ' ')) {
      const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : 'same'
      hunk.lines.push({ kind, text: line.slice(1), old: kind === 'add' ? null : old++, new: kind === 'del' ? null : now++ })
      if (kind === 'add') file.additions++
      if (kind === 'del') file.deletions++
    } else if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      old = Number(m?.[1] ?? 0)
      now = Number(m?.[2] ?? 0)
      hunk = { header: line, lines: [] }
      file.hunks.push(hunk)
    } else if (hunk) {
      // `\ No newline at end of file`, or the blank line after the last hunk.
      continue
    } else if (line.startsWith('new file mode')) file.status = 'added'
    else if (line.startsWith('deleted file mode')) file.status = 'deleted'
    else if (line.startsWith('rename from ')) {
      file.status = 'renamed'
      file.from = line.slice('rename from '.length)
    } else if (line.startsWith('rename to ')) file.path = line.slice('rename to '.length)
    else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true
    else if (line.startsWith('--- ')) {
      if (side(line.slice(4)) == null) file.status = 'added'
    } else if (line.startsWith('+++ ')) {
      const to = side(line.slice(4))
      if (to == null) file.status = 'deleted'
      else file.path = to
    }
  }
  return files
}

export interface ReviewComment {
  path: string
  /** The line as numbered after the change, or before it for a removed line. */
  line: number
  quote: string
  text: string
}

/** The message that carries the developer's line comments to the agent. */
export const reviewMessage = (comments: ReviewComment[]) =>
  ['Review comments on your changes:', ...comments.map((c) => `**${c.path}:${c.line}**\n> ${c.quote.trim() || '(empty line)'}\n${c.text.trim()}`)].join('\n\n')
