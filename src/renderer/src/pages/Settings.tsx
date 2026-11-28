// Application settings, edited as a draft and saved explicitly.

import { Check, CircleCheck, CircleX, FolderOpen } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import type { AppState, EnvCheck } from '../../../shared/api'
import type { MergePolicy, Settings } from '../../../shared/model'
import { MERGE_POLICY_LABEL } from '../../../shared/model'
import { Card, PageHeader, SettingRow, Segmented, Toggle } from '../components/ui'
import { send, toast } from '../lib/store'

const PERMISSION_MODES: [string, string][] = [
  ['', 'Use Claude Code settings'],
  ['manual', 'Ask for every tool'],
  ['acceptEdits', 'Auto-accept file edits'],
  ['auto', 'Auto mode'],
  ['plan', 'Plan first'],
]
const MODELS = ['', 'opus', 'sonnet', 'haiku', 'fable']
const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max']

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

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card title={title}>
      <div className="divide-y divide-base-content/6">{children}</div>
    </Card>
  )
}

export function SettingsPage({ s }: { s: AppState }) {
  const [draft, setDraft] = useState<Settings>(s.settings)
  // Follow changes made elsewhere (theme toggle, Resources page) unless there are unsaved edits.
  const seen = useRef(s.settings)
  useEffect(() => {
    setDraft((d) => (JSON.stringify(d) === JSON.stringify(seen.current) ? s.settings : d))
    seen.current = s.settings
  }, [s.settings])
  const dirty = JSON.stringify(draft) !== JSON.stringify(s.settings)
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }))

  return (
    <div className="scroll-thin -mr-4 flex-1 overflow-y-auto pr-4">
      <PageHeader
        title="Settings"
        subtitle="Preferences are stored locally in Craft Pilot's database."
        actions={
          <>
            {dirty && (
              <button className="btn btn-ghost btn-sm" onClick={() => setDraft(s.settings)}>
                Discard
              </button>
            )}
            <button
              className="btn btn-primary btn-sm"
              disabled={!dirty}
              onClick={() => {
                send({ type: 'updateSettings', settings: draft })
                toast('success', 'Settings saved')
              }}
            >
              <Check size={15} /> Save changes
            </button>
          </>
        }
      />
      <div className="mx-auto max-w-3xl space-y-5 pb-8">
        <Group title="Claude Code">
          <SettingRow title="CLI path" description="Leave empty to use `claude` from PATH.">
            <input className="input input-sm w-72" placeholder="claude" value={draft.claudePath} onChange={(e) => set('claudePath', e.target.value)} />
          </SettingRow>
          <SettingRow title="Model" description="Alias or full model name. Empty uses Claude Code's default.">
            <div className="flex w-72 gap-2">
              <input className="input input-sm min-w-0 flex-1" placeholder="default" list="models" value={draft.model} onChange={(e) => set('model', e.target.value)} />
              <datalist id="models">
                {MODELS.filter(Boolean).map((m) => <option key={m} value={m} />)}
              </datalist>
            </div>
          </SettingRow>
          <SettingRow title="Permission mode" description="Claude Code's own permission system stays in charge; prompts arrive in the Inbox.">
            <select className="select select-sm w-72" value={draft.permissionMode} onChange={(e) => set('permissionMode', e.target.value)}>
              {PERMISSION_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </SettingRow>
          <SettingRow title="Effort" description="Reasoning effort passed with --effort.">
            <select className="select select-sm w-72" value={draft.effort} onChange={(e) => set('effort', e.target.value)}>
              {EFFORTS.map((e) => <option key={e} value={e}>{e || 'Default'}</option>)}
            </select>
          </SettingRow>
        </Group>

        <Group title="Tasks & pull requests">
          <SettingRow title="Pull request merges" description="Whether agents may run `gh pr merge`. Every agent merge is logged and notified; pushes to the default branch stay blocked either way.">
            <select className="select select-sm w-72" value={draft.mergePolicy} onChange={(e) => set('mergePolicy', e.target.value as MergePolicy)}>
              {(Object.keys(MERGE_POLICY_LABEL) as MergePolicy[]).map((k) => <option key={k} value={k}>{MERGE_POLICY_LABEL[k]}</option>)}
            </select>
          </SettingRow>
          <SettingRow title="Require approval" description="New tasks wait for your approval before they can run. Starting from Issues & PRs counts as approval.">
            <Toggle checked={draft.requireApproval} onChange={(v) => set('requireApproval', v)} />
          </SettingRow>
          <SettingRow title="Worktree folder" description="Where isolated worktrees are created. Empty uses Craft Pilot's data folder.">
            <input className="input input-sm w-72" placeholder="default" value={draft.worktreeRoot} onChange={(e) => set('worktreeRoot', e.target.value)} />
          </SettingRow>
          <SettingRow title="GitHub refresh" description="How often issues, pull requests and checks are re-fetched. 0 = manual only.">
            <label className="input input-sm w-32">
              <input type="number" min={0} max={120} value={draft.githubRefreshMinutes} onChange={(e) => set('githubRefreshMinutes', Math.max(0, Number(e.target.value) || 0))} />
              min
            </label>
          </SettingRow>
          <p className="faint pt-3 text-xs">Concurrency, build jobs and time limits live on the Resources page.</p>
        </Group>

        <Group title="Notifications & appearance">
          <SettingRow title="Windows notifications" description="Notify when Claude needs input, a task finishes or fails, a session stalls, or an agent merges a PR.">
            <Toggle checked={draft.notifications} onChange={(v) => set('notifications', v)} />
          </SettingRow>
          <SettingRow title="Theme">
            <Segmented<Settings['theme']> value={draft.theme} onChange={(v) => set('theme', v)} options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]} />
          </SettingRow>
        </Group>

        <Group title="Environment">
          <EnvRow name="Claude Code" check={s.env.claude} />
          <EnvRow name="GitHub CLI" check={s.env.gh} />
          <EnvRow name="Git" check={s.env.git} />
          <div className="flex items-center gap-3 py-2 text-sm">
            <span className="w-[calc(7rem+27px)] shrink-0 font-medium">Data folder</span>
            <span className="muted min-w-0 flex-1 truncate font-mono text-xs">{s.dataDir}</span>
            <button className="btn btn-ghost btn-xs btn-square" title="Open data folder" onClick={() => window.api.openPath(s.dataDir)}>
              <FolderOpen size={14} />
            </button>
          </div>
        </Group>
      </div>
    </div>
  )
}
