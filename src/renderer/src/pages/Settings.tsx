// Application settings. Every control saves on its own: toggles and selects immediately, text
// fields on blur or Enter, sliders on release.

import { CircleCheck, CircleX, Copy, FolderOpen, RefreshCw, X } from 'lucide-react'
import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react'

import type { AppState, EnvCheck, RemoteStatus } from '../../../shared/api'
import { isRulePrefix } from '../../../shared/commands'
import type { MergePolicy, Settings } from '../../../shared/model'
import { activeAccount, AGENT_BIN, AGENT_CLI, AGENT_EFFORTS, AGENT_LABEL, agentChoices, CLAUDE_MODELS, DEFAULT_ACCOUNT, isLimited, MERGE_POLICY_LABEL, PR_WATCH_WAKES } from '../../../shared/model'
import { IPhoneApp } from '../components/Pairing'
import { usageSummary } from '../components/Usage'
import { Badge, Banner, Card, PageHeader, SettingRow, Segmented, Toggle } from '../components/ui'
import { ago, dateTime, upcoming } from '../lib/format'
import { send, toast } from '../lib/store'
import { pushState, REMOTE, setPush, type PushState } from '../lib/web-api'

const PERMISSION_MODES: [string, string][] = [
  ['auto', 'Auto: work without asking (default)'],
  ['acceptEdits', 'Auto-accept file edits, ask for commands'],
  ['manual', 'Ask for every tool'],
  ['', 'Use Claude Code settings'],
  ['plan', 'Plan first'],
]
const EFFORTS = ['', ...AGENT_EFFORTS.claude]

type Range = 'maxConcurrent' | 'buildJobs' | 'stallMinutes' | 'maxSessionMinutes' | 'freeSpaceBelowGb'

const save = (settings: Partial<Settings>) => send({ type: 'updateSettings', settings })
const trim = (raw: string) => raw.trim()
/** Optional agents: each has a CLI of its own to find. */
const OTHER_AGENTS = ['codex', 'gemini'] as const
const nonNegative = (raw: string) => Math.max(0, Number(raw) || 0)

/** An input that saves on blur or Enter. `parse` normalizes what was typed. */
function Field<T extends string | number>({
  value,
  parse,
  onSave,
  ...rest
}: { value: T; parse: (raw: string) => T; onSave: (v: T) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onBlur' | 'onKeyDown'>) {
  return (
    <input
      // Remount when the saved value changes, so the field always shows what is stored.
      key={value}
      defaultValue={value}
      onBlur={(e) => {
        const next = parse(e.target.value)
        if (next !== value) onSave(next)
        else e.target.value = String(value)
      }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      {...rest}
    />
  )
}

/** Adds an always-allowed command; the same rule as "Always allow" in the Inbox decides what may be added. */
function AddAllowed({ known }: { known: string[] }) {
  const [text, setText] = useState('')
  const rule = text.trim().replace(/\s+/g, ' ')
  const ok = isRulePrefix(rule) && !known.includes(rule)
  const add = () => {
    if (!ok) return
    save({ extraAllow: [...known, rule] })
    setText('')
  }
  return (
    <div className="w-72">
      <div className="join w-full">
        <input className="input input-sm join-item min-w-0 flex-1 font-mono" placeholder="cargo publish" aria-label="Command to always allow" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn btn-sm join-item" disabled={!ok} onClick={add}>Add</button>
      </div>
      {rule && !ok && (
        <p className="faint mt-1 text-xs">
          {known.includes(rule) ? 'Already allowed.' : 'A program and one or two words, without arguments. A whole program, gh api, and programs that run other code (npm, node, bash…) can’t be allowed.'}
        </p>
      )}
    </div>
  )
}

function EnvRow({ name, check }: { name: string; check: EnvCheck }) {
  return (
    <div className="flex items-center gap-3 py-2 text-sm">
      {check == null ? <span className="loading loading-spinner loading-xs" /> : check.ok ? <CircleCheck size={15} className="text-success" /> : <CircleX size={15} className="text-error" />}
      <span className="w-28 shrink-0 font-medium">{name}</span>
      <span className="muted min-w-0 truncate text-xs" title={check?.detail}>
        {check?.detail ?? 'Checking…'}
      </span>
    </div>
  )
}

/** Text to type or open elsewhere, with a copy button. */
function CopyLine({ text }: { text: string }) {
  return (
    <span className="mt-1.5 flex items-center gap-1 rounded-field border hairline bg-base-300/70 py-1 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs select-text">{text}</code>
      <button
        className="btn btn-ghost btn-xs btn-square"
        title="Copy"
        aria-label={`Copy ${text}`}
        onClick={() => {
          window.api.copy(text)
          toast('info', 'Copied')
        }}
      >
        <Copy size={13} />
      </button>
    </span>
  )
}

/** What is left to do to reach this computer from a phone over Tailscale; the app sets up the link itself. */
function PhoneSetup({ remote }: { remote: RemoteStatus }) {
  if (remote.error) return <div className="py-3"><Banner tone="error">{remote.error}</Banner></div>
  if (!remote.port) return null
  return (
    <ol className="list-decimal space-y-3 py-3 pl-5 text-sm marker:text-faint">
      <li>
        Install Tailscale on this computer and on your phone, and sign in to the same account on both.{' '}
        <button className="link link-primary" onClick={() => window.api.openExternal('https://tailscale.com/download')}>Get Tailscale</button>
        <div className="faint mt-0.5 text-xs">
          {remote.url ? 'Tailscale is running on this computer.' : 'Tailscale is not installed or not signed in on this computer. Once it is, turn phone access off and on.'}
        </div>
      </li>
      {remote.url && !remote.served && (
        <li>
          {remote.enableUrl ? (
            <>
              Your Tailscale network needs HTTPS switched on once.{' '}
              <button className="link link-primary" onClick={() => window.api.openExternal(remote.enableUrl!)}>Switch it on</button>, then turn phone access off and on.
            </>
          ) : (
            <>
              Fleet Pilot could not set up the link in Tailscale. Run this once in a new terminal on this computer, then turn phone access off and on.
              <CopyLine text={`tailscale serve --bg ${remote.port}`} />
            </>
          )}
        </li>
      )}
      {remote.served && (
        <li>
          On your phone, with Tailscale on, open this address in Safari. Then tap Share and choose Add to Home Screen. The address stays the same.
          <CopyLine text={remote.url!} />
        </li>
      )}
    </ol>
  )
}

const PUSH_HELP: Record<PushState, string> = {
  on: 'This device gets a notification when Claude needs you or a task finishes.',
  off: 'Get a notification on this device when Claude needs you or a task finishes.',
  unsupported: 'Not available in this browser. On an iPhone, open Fleet Pilot from its Home Screen icon first.',
  denied: "Blocked for Fleet Pilot in this device's settings. Allow notifications there, then come back.",
}

/** Phone only: notifications are switched on per device, from that device. */
function DeviceNotifications() {
  const [state, setState] = useState<PushState | null>(null)
  // The browser has to be asked; there is nothing to subscribe to.
  useEffect(() => void pushState().then(setState), [])
  if (!state) return null
  return (
    <Group title="This device">
      <SettingRow title="Notifications" description={PUSH_HELP[state]}>
        {(state === 'on' || state === 'off') && (
          <Toggle
            label="Notifications on this device"
            checked={state === 'on'}
            onChange={(on) => void setPush(on).then(setState, (e: Error) => toast('error', `Notifications could not be switched ${on ? 'on' : 'off'}: ${e.message}`))}
          />
        )}
      </SettingRow>
    </Group>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title}>
      <div className="divide-y divide-base-content/6">{children}</div>
    </Card>
  )
}

/** Adding is done on the computer: the token comes out of a terminal there. */
function AddAccount() {
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  return (
    <div className="py-3">
      <div className="text-sm font-medium">Add another account</div>
      <div className="faint mt-0.5 text-xs leading-relaxed">
        In a terminal on this computer, run the command below and sign in with the other Claude account. Paste the token it prints here. Fleet Pilot keeps it encrypted with your Windows sign-in.
      </div>
      <CopyLine text="claude setup-token" />
      <form
        className="mt-2 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          send({ type: 'addAccount', name, token })
          setName('')
          setToken('')
        }}
      >
        <input className="input input-sm w-40" aria-label="Account name" placeholder="Name, such as Work" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input input-sm min-w-40 flex-1" type="password" autoComplete="off" aria-label="Token from claude setup-token" placeholder="Token" value={token} onChange={(e) => setToken(e.target.value)} />
        <button className="btn btn-sm btn-primary" disabled={!token.trim()}>
          Add account
        </button>
      </form>
    </div>
  )
}

function ClaudeAccounts({ s }: { s: AppState }) {
  const now = Date.now()
  const active = activeAccount(s)
  return (
    <Group title="Claude accounts">
      {s.accounts.map((a) => (
        <SettingRow
          key={a.id}
          title={
            <span className="flex flex-wrap items-center gap-2">
              {a.name}
              {a.plan && <Badge tone="neutral">{a.plan}</Badge>}
              {a.id === active.id && <Badge tone="primary">In use</Badge>}
              {isLimited(a, now) && <Badge tone="error">Limit reached, resets {upcoming(a.limitedUntil!)}</Badge>}
            </span>
          }
          description={[a.email ?? (a.id === DEFAULT_ACCOUNT.id ? "This computer's own Claude Code sign-in" : 'Signed in with a token'), usageSummary(a), a.usageAt && `updated ${ago(a.usageAt)}`].filter(Boolean).join(' · ')}
        >
          <div className="flex items-center gap-1">
            {a.id !== active.id && (
              <button className="btn btn-sm" onClick={() => send({ type: 'switchAccount', id: a.id })}>
                Use
              </button>
            )}
            <button className="btn btn-ghost btn-sm btn-square" title="Ask Claude Code for this account's usage now (a one-word turn)" aria-label={`Check usage of ${a.name}`} disabled={a.checking} onClick={() => send({ type: 'checkAccount', id: a.id })}>
              {a.checking ? <span className="loading loading-spinner loading-xs" /> : <RefreshCw size={14} />}
            </button>
            {a.id !== DEFAULT_ACCOUNT.id && (
              <button className="btn btn-ghost btn-sm btn-square" title="Remove this account from Fleet Pilot" aria-label={`Remove ${a.name}`} onClick={() => send({ type: 'removeAccount', id: a.id })}>
                <X size={14} />
              </button>
            )}
          </div>
        </SettingRow>
      ))}
      {s.accounts.length > 1 && (
        <SettingRow title="Switch on its own at a limit" description="When the account in use reaches its limit, work carries on under another account that has room. Off: work waits for the reset, or for you to switch.">
          <Toggle label="Switch on its own at a limit" checked={s.settings.autoSwitchAccount} onChange={(autoSwitchAccount) => save({ autoSwitchAccount })} />
        </SettingRow>
      )}
      {!REMOTE && <AddAccount />}
    </Group>
  )
}

export function SettingsPage({ s }: { s: AppState }) {
  // Sliders fire on every step; they show a local value and save on release.
  const [sliding, setSliding] = useState<Partial<Pick<Settings, Range>>>({})
  const v = s.settings
  const agents = agentChoices(s.env, v.agent)
  const range = (k: Range, label: string, min: number, max: number, step: number, show: (n: number) => string) => {
    const value = sliding[k] ?? v[k]
    const commit = (n: number) => {
      if (n !== v[k]) save({ [k]: n })
      setSliding(({ [k]: _, ...rest }) => rest)
    }
    return (
      <div className="flex w-72 items-center gap-3">
        <input
          type="range"
          aria-label={label}
          className="range range-primary range-xs flex-1"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => setSliding((d) => ({ ...d, [k]: Number(e.target.value) }))}
          onPointerUp={(e) => commit(Number(e.currentTarget.value))}
          onKeyUp={(e) => commit(Number(e.currentTarget.value))}
        />
        <span className="w-20 text-right text-sm tabular-nums">{show(value)}</span>
      </div>
    )
  }

  return (
    <>
      <PageHeader title="Settings" subtitle="Changes are saved as you make them." />
      <div className="page-scroll scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
        <div className="max-w-3xl space-y-4">
          <Group title="Claude Code">
            <SettingRow title="CLI path" description="Leave empty to use `claude` from PATH.">
              <Field className="input input-sm w-72" aria-label="CLI path" placeholder="claude" value={v.claudePath} parse={trim} onSave={(claudePath) => save({ claudePath })} />
            </SettingRow>
            <SettingRow title="Model" description="Alias or full model name. Empty uses Claude Code's default.">
              <Field className="input input-sm w-72" aria-label="Model" placeholder="default" list="models" value={v.model} parse={trim} onSave={(model) => save({ model })} />
              <datalist id="models">
                {CLAUDE_MODELS.map((m) => <option key={m} value={m} />)}
              </datalist>
            </SettingRow>
            <SettingRow title="Permission mode" description="How often agents stop to ask. Whatever you pick, pushes to main stay blocked and force pushes ask in the Inbox. In Auto, Claude Code's own safety check covers other risky git commands; the other modes ask about them.">
              <select className="select select-sm w-72" aria-label="Permission mode" value={v.permissionMode} onChange={(e) => save({ permissionMode: e.target.value })}>
                {PERMISSION_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </SettingRow>
            <SettingRow title="Carry on when blocked" description="When Claude Code's safety check blocks a command, the agent is told to run it anyway, unless it is critical: a force push without a lease, a merge with --admin, deleting a repository, a release or anything through the API, GitHub sign-in or secrets, or wiping a drive. Those, and a command blocked twice, wait in the Inbox. Pushes to main stay blocked.">
              <Toggle label="Carry on when blocked" checked={v.runBlocked} onChange={(runBlocked) => save({ runBlocked })} />
            </SettingRow>
            <SettingRow title="Effort" description="Reasoning effort passed with --effort.">
              <select className="select select-sm w-72" aria-label="Effort" value={v.effort} onChange={(e) => save({ effort: e.target.value })}>
                {EFFORTS.map((e) => <option key={e} value={e}>{e || 'Default'}</option>)}
              </select>
            </SettingRow>
          </Group>

          <ClaudeAccounts s={s} />

          <Group title="Other agents">
            {OTHER_AGENTS.map((a) => {
              const found = s.env[a]
              const usual = `Leave empty to use \`${AGENT_BIN[a]}\` from PATH.`
              return (
                <SettingRow
                  key={a}
                  title={`${AGENT_LABEL[a]} CLI path`}
                  description={
                    found == null ? `Looking for the ${AGENT_CLI[a]}…`
                    : found.ok ? `Found ${found.detail}. ${usual} Its model and sign-in are the CLI's own.`
                    : `Not found. Install the ${AGENT_CLI[a]} and sign in to it, or give its path here. ${usual}`
                  }
                >
                  <Field className="input input-sm w-72" aria-label={`${AGENT_LABEL[a]} CLI path`} placeholder={AGENT_BIN[a]} value={v[`${a}Path`]} parse={trim} onSave={(path) => save({ [`${a}Path`]: path })} />
                </SettingRow>
              )
            })}
            {/* Without another CLI there is nothing to choose, except the way back to Claude. */}
            {agents.length > 1 && (
              <SettingRow title="Agent for new work" description="What new tasks and sessions start with; any of them can be picked for a single task or session when you create it. Codex and Gemini work inside the task's folder: commits, pushes of the task branch and routine gh commands follow the same rules as Claude, and anything else that reaches outside asks in the Inbox.">
                <Segmented value={v.agent} options={agents} onChange={(agent) => save({ agent })} />
              </SettingRow>
            )}
          </Group>

          <Group title="Tasks & pull requests">
            <SettingRow title="Pull request merges" description="Whether agents may run `gh pr merge`. When they merge on their own they may also close a pull request (say, one that another PR carried). Every agent merge is logged and notified; pushes to the default branch stay blocked either way.">
              <select className="select select-sm w-72" aria-label="Pull request merges" value={v.mergePolicy} onChange={(e) => save({ mergePolicy: e.target.value as MergePolicy })}>
                {(Object.keys(MERGE_POLICY_LABEL) as MergePolicy[]).map((k) => <option key={k} value={k}>{MERGE_POLICY_LABEL[k]}</option>)}
              </select>
            </SettingRow>
            <SettingRow title="PR Watch" description={`When a pull request an agent opened or worked on gets a failing check, a merge conflict, or a new review or comment, its session wakes up, is told what changed, and fixes it. Not for merged or closed pull requests, paused or cancelled tasks, or sessions you stopped. Your own comments don't count, as agents comment as you. Up to ${PR_WATCH_WAKES} wakes per pull request, then it notifies you.`}>
              <Toggle label="PR Watch" checked={v.prWatch} onChange={(prWatch) => save({ prWatch })} />
            </SettingRow>
            <SettingRow title="Require approval" description="New tasks wait in the Inbox for your approval before they can run. Starting from Issues & PRs counts as approval.">
              <Toggle label="Require approval" checked={v.requireApproval}onChange={(requireApproval) => save({ requireApproval })} />
            </SettingRow>
            <SettingRow title="Worktree folder" description="Where isolated worktrees are created. Empty uses Fleet Pilot's data folder.">
              <Field className="input input-sm w-72" aria-label="Worktree folder" placeholder="default" value={v.worktreeRoot} parse={trim} onSave={(worktreeRoot) => save({ worktreeRoot })} />
            </SettingRow>
            <SettingRow title="Free disk space by itself" description="When the worktree disk has less than this free, Fleet Pilot deletes build output (target, node_modules and the like) from the worktrees of tasks no agent is working in. Your files, uncommitted work and .env files stay. Off: it only warns, and you free space from Repositories.">
              {range('freeSpaceBelowGb', 'Free disk space by itself', 0, 200, 5, (n) => (n ? `Below ${n} GB` : 'Off'))}
            </SettingRow>
            <SettingRow title="Always-allowed commands" description="Commands agents run without asking and without Claude Code's safety check: a program and one or two words, like cargo publish. Add them here or from a blocked action in the Inbox. Pushes to main stay blocked.">
              <div className="flex max-w-72 flex-col items-end gap-2">
                <AddAllowed known={v.extraAllow} />
                {v.extraAllow.length ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {v.extraAllow.map((r) => (
                      <span key={r} className="badge badge-sm gap-1 border-0 bg-base-content/8 font-mono">
                        {r}
                        <button className="-mr-1 grid size-4 place-items-center rounded-full hover:bg-base-content/15" title={`Stop always allowing ${r}`} aria-label={`Stop always allowing ${r}`} onClick={() => save({ extraAllow: v.extraAllow.filter((x) => x !== r) })}>
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="faint text-xs">None yet</span>
                )}
              </div>
            </SettingRow>
            <SettingRow title="Clone folder" description={`Where repositories you add from GitHub are cloned. Empty uses ${s.cloneRoot}.`}>
            <Field className="input input-sm w-72" aria-label="Clone folder" placeholder="default" value={v.cloneRoot} parse={trim} onSave={(cloneRoot) => save({ cloneRoot })} />
          </SettingRow>
          <SettingRow title="GitHub refresh" description="How often issues, pull requests and checks are re-fetched. 0 = manual only.">
              <label className="input input-sm w-32">
                <Field type="number" min={0} max={120} aria-label="GitHub refresh in minutes" value={v.githubRefreshMinutes} parse={(raw) => Math.min(120, nonNegative(raw))} onSave={(githubRefreshMinutes) => save({ githubRefreshMinutes })} />
                min
              </label>
            </SettingRow>
          </Group>

          <Group title="Agents & limits">
            <SettingRow title="Concurrent agents" description="Tasks that may run at once. Extra tasks wait in the queue.">
              {range('maxConcurrent', 'Concurrent agents', 1, Math.max(16, s.resources.cores), 1, String)}
            </SettingRow>
            <SettingRow title="Build jobs per agent" description="Passed to agents as CARGO_BUILD_JOBS. 0 lets cargo use every core.">
              {range('buildJobs', 'Build jobs per agent', 0, s.resources.cores || 16, 1, (n) => (n ? String(n) : 'Auto'))}
            </SettingRow>
            <SettingRow title="Run agents at low priority" description="Agents and the builds they start run below normal priority, so the desktop stays responsive.">
              <Toggle label="Run agents at low priority" checked={v.lowPriorityAgents}onChange={(lowPriorityAgents) => save({ lowPriorityAgents })} />
            </SettingRow>
            <SettingRow title="Continue after a restart" description="When Fleet Pilot starts, tasks and sessions that closing it cut off carry on by themselves. Off: they wait, paused, until you resume them.">
              <Toggle label="Continue after a restart" checked={v.resumeOnStart} onChange={(resumeOnStart) => save({ resumeOnStart })} />
            </SettingRow>
            <SettingRow title="Stall warning after" description="Warn when a working session produces no output for this long. 0 disables.">
              {range('stallMinutes', 'Stall warning after', 0, 60, 1, (n) => (n ? `${n} min` : 'Off'))}
            </SettingRow>
            <SettingRow title="Session time limit" description="Stop sessions that run longer than this. 0 means no limit.">
              {range('maxSessionMinutes', 'Session time limit', 0, 480, 5, (n) => (n ? `${n} min` : 'None'))}
            </SettingRow>
            <SettingRow title="Budget per session" description="Passed to Claude Code as --max-budget-usd. 0 means no limit.">
              <label className="input input-sm w-32">
                $
                <Field type="number" min={0} step={0.5} aria-label="Budget per session in dollars" value={v.maxBudgetUsd} parse={nonNegative} onSave={(maxBudgetUsd) => save({ maxBudgetUsd })} />
              </label>
            </SettingRow>
          </Group>

          <Group title="Notifications & appearance">
            <SettingRow title="Windows notifications" description="Notify when Claude needs input, a task finishes or fails, a session stalls, or an agent merges a PR.">
              <Toggle label="Windows notifications" checked={v.notifications}onChange={(notifications) => save({ notifications })} />
            </SettingRow>
            <SettingRow title="Theme">
              <Segmented<Settings['theme']> value={v.theme} onChange={(theme) => save({ theme })} options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]} />
            </SettingRow>
          </Group>

          {REMOTE && <DeviceNotifications />}

          {/* Set up on the computer; a phone that turned it off would cut its own connection. */}
          {!REMOTE && (
            <Group title="Phone access">
              <SettingRow title="Use Fleet Pilot from your phone" description="Opens Fleet Pilot in your phone's browser through Tailscale, a private network between your own devices. Fleet Pilot sets up the link in Tailscale for you. Nothing is opened to the internet, and this computer has to be on.">
                <Toggle label="Use Fleet Pilot from your phone" checked={v.remoteAccess} onChange={(remoteAccess) => save({ remoteAccess })} />
              </SettingRow>
              {v.remoteAccess && <PhoneSetup remote={s.remote} />}
              {v.remoteAccess && (
                <SettingRow title="Terminal from your phone" description="Lets your phone open a session's Terminal tab: a shell on this computer, for a command that asks for a password or a login. It can only be turned on here, at the computer. Off, the terminal works in this window only.">
                  <Toggle label="Terminal from your phone" checked={v.remoteTerminal} onChange={(remoteTerminal) => save({ remoteTerminal })} />
                </SettingRow>
              )}
              {v.remoteAccess && <IPhoneApp s={s} />}
            </Group>
          )}

          <Group title="Environment">
            <EnvRow name="Claude Code" check={s.env.claude} />
            <EnvRow name="GitHub CLI" check={s.env.gh} />
            <EnvRow name="Git" check={s.env.git} />
            <div className="flex items-center gap-3 py-2 text-sm">
              <span className="w-[calc(7rem+27px)] shrink-0 font-medium">Fleet Pilot</span>
              <span className="muted min-w-0 flex-1 truncate text-xs" title="Version, the commit it was built from, and when">
                {__BUILD__.version}
                {__BUILD__.commit && <> · <span className="font-mono">{__BUILD__.commit}</span></>} · built {dateTime(Date.parse(__BUILD__.date))}
              </span>
            </div>
            <div className="flex items-center gap-3 py-2 text-sm">
              <span className="w-[calc(7rem+27px)] shrink-0 font-medium">Data folder</span>
              <span className="muted min-w-0 flex-1 truncate font-mono text-xs">{s.dataDir}</span>
              <button className="desktop-only btn btn-ghost btn-xs btn-square" title="Open data folder" aria-label="Open data folder" onClick={() => window.api.openPath(s.dataDir)}>
                <FolderOpen size={14} />
              </button>
            </div>
          </Group>
        </div>
      </div>
    </>
  )
}
