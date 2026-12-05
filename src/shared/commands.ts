// Shell commands and the Claude Code permission rules that cover them. Used by the engine (to
// write rules) and the Inbox (to show what "Always allow" would add).

/** Claude Code's message when auto mode's classifier refuses a tool call. */
export const BLOCKED_BY_AUTO_MODE = /denied by the Claude Code auto mode classifier/

/**
 * Read-only commands agents chain after a write (`gh pr merge …; gh pr view …`). A chained command
 * only skips auto mode's classifier when every part of it is allowed, so these are allowed outright.
 */
export const READ_ALLOW = ['gh pr view', 'gh pr list', 'gh pr checks', 'gh pr diff', 'gh pr status', 'gh issue view', 'gh issue list', 'gh run view', 'gh run list', 'git fetch']

/**
 * Commands that stay the developer's call even when blocked actions run on their own: a force push
 * without a lease, a merge that skips checks, deleting a repository or release, a DELETE through the
 * API, account and secret settings, and wiping a drive or home folder.
 */
const CRITICAL = [
  /\bgit\b[^;|&\n]*\bpush\b[^;|&\n]*\s(--force(?![-\w])|-f\b|\+\S)/,
  /\bgh\s+pr\s+merge\b[^;|&\n]*--admin/,
  /\bgh\s+(repo|release)\s+delete\b/,
  /\bgh\s+(auth|secret|variable|ssh-key|gpg-key)\b/,
  /\bgh\s+api\b[^;|&\n]*(-X|--method)[\s=]*['"]?DELETE/i,
  /\brm\s+(-\w+\s+)*(\/|~|\$HOME|[A-Za-z]:[\\/]?)\*?(\s|$)/,
]
export const isCritical = (command: string) => CRITICAL.some((r) => r.test(command))

/** Programs that run other code: a rule for one of these would allow anything. */
const RUNS_CODE = /^(bash|sh|zsh|pwsh|powershell|cmd|node|deno|bun|python\d*|py|ruby|perl|npx|npm|pnpm|yarn|env|sudo|xargs|eval|exec|timeout)$/

/** How a part of a loop or a condition starts: shell syntax, not a program. */
const CONTROL_FLOW = /^(for|while|until|if|case|do|then|else|elif|function)\s/

/**
 * A rule prefix the developer may add from the Inbox: a program and one or two subcommand words
 * (`gh pr close`, `git fetch`). A whole program (`gh`) is too broad to hand out from a card, as is
 * `gh api`, which reaches all of GitHub, and anything that runs other code is refused.
 */
export const isRulePrefix = (p: unknown): p is string =>
  typeof p === 'string' && /^[\w.-]+( [a-z][a-z-]*){1,2}$/.test(p) && !RUNS_CODE.test(p.split(' ')[0]!) && !p.startsWith('gh api')

/** Words that start a line of code, not a command. */
const CODE_WORD = /^(const|let|var|import|export|return|function|class|if|for|while|type|interface|def|fn|pub|use|async|await|new|public|private|static)$/

/** Inline code that reads as a command line to run: a program and at least one more word, on one line. */
export const looksLikeCommand = (code: string) => /^[a-z][\w.-]*( \S+)+$/.test(code) && code.length <= 400 && !CODE_WORD.test(code.split(' ')[0]!)

/** The parts of a command line, split on `;`, `&&`, `||`, `|` and newlines outside quotes. */
export function commandParts(command: string): string[] {
  const parts: string[] = []
  let part = ''
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === ';' || c === '\n' || c === '|' || (c === '&' && command[i + 1] === '&')) {
      parts.push(part)
      part = ''
      if (command[i + 1] === c) i++
      continue
    }
    part += c
  }
  return [...parts, part].map((p) => p.trim()).filter(Boolean)
}

/**
 * Rule prefixes that would let `command` run next time, leaving out what `known` (and the
 * read-only list) already covers. One-word commands (`tail -3`) get none, and neither does a
 * command with a loop or a condition: no rule covers those, so the command would be checked anyway.
 */
export function allowPrefixes(command: string, known: string[] = []): string[] {
  const parts = commandParts(command)
  if (parts.some((p) => CONTROL_FLOW.test(p))) return []
  const covered = new Set([...READ_ALLOW, ...known])
  const out = new Set<string>()
  // `VAR=value` in front of the program is skipped; `VAR=$(program …)` is not a program's prefix.
  const assigns = (w: string) => /^\w+=(?!\$\(|`)/.test(w)
  for (const part of parts) {
    const words = part.split(/\s+/).filter((w, i, all) => !(assigns(w) && all.slice(0, i).every(assigns)))
    let n = 1
    while (n < 3 && /^[a-z][a-z-]*$/.test(words[n] ?? '')) n++
    const prefix = words.slice(0, n).join(' ')
    if (isRulePrefix(prefix) && !covered.has(prefix)) out.add(prefix)
  }
  return [...out]
}
