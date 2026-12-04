// A pending question with everything needed to answer it, as the desktop Inbox has it
// (src/renderer/src/pages/Inbox.tsx): questions with choices, permissions, plans, review
// outcomes, and blocked actions with the pull request their command acts on.

import { router } from 'expo-router'
import { memo, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { SFSymbol } from 'sf-symbols-typescript'

import type { Answer } from '@shared/api'
import { allowPrefixes } from '@shared/commands'
import { hasConflicts, summarizeChecks } from '@shared/github'
import type { Question, QuestionKind, ReviewDecision } from '@shared/model'
import { QUESTION_KIND_LABEL, questionChoices, questionSummary } from '@shared/model'

import { act, tap } from '@/lib/act'
import { useFleet } from '@/lib/fleet'
import { ago } from '@/lib/format'
import { MONO, useTheme, type Theme } from '@/lib/theme'

import { Markdown } from './Markdown'
import { Badge, Button, Card, Icon, Label, PAD } from './ui'

export const QUESTION_ICON: Record<QuestionKind, SFSymbol> = { question: 'questionmark.circle', permission: 'checkmark.shield', plan: 'doc.text', blocked: 'exclamationmark.shield', review: 'checklist' }

const answer = (q: Question, a: Answer) => act({ type: 'answer', questionId: q.id, answer: a })

function Field({ t, ...props }: { t: Theme } & React.ComponentProps<typeof TextInput>) {
  return <TextInput placeholderTextColor={t.faint} {...props} style={[st.field, { color: t.text, backgroundColor: t.fill }, props.style]} />
}

const Mono = ({ t, children }: { t: Theme; children: string }) => (
  <Text selectable style={[st.mono, { color: t.text, backgroundColor: t.fill }]} numberOfLines={12}>
    {children}
  </Text>
)

function Choices({ q, t }: { q: Question; t: Theme }) {
  const choices = questionChoices(q)
  const [picks, setPicks] = useState<string[][]>(() => choices.map(() => []))
  const [other, setOther] = useState<string[]>(() => choices.map(() => ''))
  const complete = choices.every((_, i) => picks[i]?.length || other[i]?.trim())
  return (
    <View style={{ gap: 18 }}>
      {choices.map((c, i) => (
        <View key={i} style={{ gap: 8 }}>
          {c.header ? <Label style={{ marginLeft: 0, marginBottom: 0 }}>{c.header}</Label> : null}
          <Text style={[st.question, { color: t.text }]}>{c.question}</Text>
          {c.options.map((o) => {
            const on = picks[i]?.includes(o.label) ?? false
            return (
              <Pressable
                key={o.label}
                onPress={() => {
                  tap()
                  setPicks(picks.map((p, j) => (j !== i ? p : c.multiSelect ? (on ? p.filter((l) => l !== o.label) : [...p, o.label]) : [o.label])))
                  if (!c.multiSelect) setOther(other.map((v, j) => (j === i ? '' : v)))
                }}
                style={[st.option, { borderColor: on ? t.primary : t.separator, backgroundColor: on ? `${t.primary}1a` : 'transparent' }]}
              >
                <Icon name={on ? (c.multiSelect ? 'checkmark.square.fill' : 'largecircle.fill.circle') : c.multiSelect ? 'square' : 'circle'} size={20} color={on ? t.primary : t.faint} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontSize: 15.5 }}>{o.label}</Text>
                  {o.description ? <Text style={{ color: t.muted, fontSize: 13.5, marginTop: 2 }}>{o.description}</Text> : null}
                </View>
              </Pressable>
            )
          })}
          <Field
            t={t}
            placeholder="Or type your own answer…"
            value={other[i]}
            onChangeText={(v) => {
              setOther(other.map((x, j) => (j === i ? v : x)))
              if (!c.multiSelect && v) setPicks(picks.map((p, j) => (j === i ? [] : p)))
            }}
          />
        </View>
      ))}
      <View style={st.answers}>
        <Button
          kind="primary"
          icon="paperplane.fill"
          title="Send answer"
          disabled={!complete}
          onPress={() => answer(q, { kind: 'choices', answers: choices.map((c, i) => [c.question, [...(picks[i] ?? []), other[i]?.trim() ?? ''].filter(Boolean).join(', ')]) })}
        />
        <Button kind="plain" title="Decline to answer" onPress={() => answer(q, { kind: 'deny', message: 'The developer chose not to answer. Continue with your best judgement or stop and explain.' })} />
      </View>
    </View>
  )
}

function Plan({ q, t, repo }: { q: Question; t: Theme; repo?: string | null }) {
  const [note, setNote] = useState('')
  return (
    <View style={{ gap: 12 }}>
      <View style={[st.box, { borderColor: t.separator }]}>
        <Markdown repo={repo}>{q.context}</Markdown>
      </View>
      <Field t={t} placeholder="Feedback if you want changes…" value={note} onChangeText={setNote} multiline style={{ minHeight: 70 }} />
      <View style={st.answers}>
        <Button kind="primary" icon="checkmark" title="Approve plan" onPress={() => answer(q, { kind: 'allow' })} />
        <Button icon="pencil" title="Request changes" disabled={!note.trim()} onPress={() => answer(q, { kind: 'deny', message: note.trim() })} />
      </View>
    </View>
  )
}

function Permission({ q, t }: { q: Question; t: Theme }) {
  const [note, setNote] = useState('')
  const merge = questionSummary(q).includes('gh pr merge')
  return (
    <View style={{ gap: 12 }}>
      <Text style={[st.question, { color: t.text }]}>{questionSummary(q)}</Text>
      {merge && <Text style={{ color: t.warning, fontSize: 14 }}>This merges a pull request on GitHub.</Text>}
      {q.context ? <Mono t={t}>{q.context}</Mono> : null}
      <Field t={t} placeholder="Guidance for the agent (sent if you deny)" value={note} onChangeText={setNote} />
      <View style={st.answers}>
        <Button kind="primary" icon="checkmark" title="Allow" onPress={() => answer(q, { kind: 'allow' })} />
        <Button kind="destructive" icon="xmark" title="Deny" onPress={() => answer(q, { kind: 'deny', message: note.trim() })} />
      </View>
    </View>
  )
}

function Review({ q, t, repo }: { q: Question; t: Theme; repo?: string | null }) {
  const round = Number((q.input as { round?: unknown } | null)?.round) || 0
  const decide = (d: ReviewDecision) => answer(q, { kind: 'choices', answers: [['review', d]] })
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: t.text, fontSize: 15 }}>
        {q.toolName} still asks for changes after {round} review {round === 1 ? 'round' : 'rounds'}. The changes are not pushed yet.
      </Text>
      <View style={[st.box, { borderColor: t.separator }]}>
        <Markdown repo={repo}>{q.context}</Markdown>
      </View>
      <View style={st.answers}>
        <Button kind="primary" icon="arrow.counterclockwise" title="Another round" onPress={() => decide('again')} />
        <Button icon="paperplane" title="Ship anyway" onPress={() => decide('ship')} />
        <Button kind="plain" title="Stop here" onPress={() => decide('stop')} />
      </View>
    </View>
  )
}

/**
 * A command Claude Code's auto mode refused. Claude carried on without it: allowing it sends Claude
 * back to run it. The pull request or issue it acts on, and what Claude said, help decide.
 */
function Blocked({ q, t, repo }: { q: Question; t: Theme; repo?: string | null }) {
  const command = String((q.input as { command?: unknown } | null)?.command ?? '')
  const extraAllow = useFleet((s) => s.settings.extraAllow)
  const repoGithub = useFleet((s) => (q.repoId == null ? undefined : s.github[q.repoId]))
  const task = useFleet((s) => s.tasks.find((x) => x.id === q.taskId && x.sessionId === q.sessionId))
  const rules = allowPrefixes(command, extraAllow)
  const target = /\bgh (pr|issue) [a-z-]+ (\d+)/.exec(command)
  const otherRepo = /--repo[= ]["']?([\w.-]+\/[\w.-]+)/.exec(command)?.[1]
  const github = !otherRepo || otherRepo.toLowerCase() === repo?.toLowerCase() ? repoGithub : undefined
  const isPr = target?.[1] === 'pr'
  const item = target && github ? (isPr ? github.prs : github.issues).find((x) => x.number === Number(target[2])) : undefined
  const note = task?.result && (task.finishedAt ?? 0) >= q.createdAt ? task.result : null
  const pr = isPr && item && 'headRefName' in item ? item : null
  const checks = pr ? summarizeChecks(pr.statusCheckRollup) : null
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: t.text, fontSize: 15 }}>Claude Code's safety check stopped this command, and Claude carried on without it.</Text>
      <Mono t={t}>{command}</Mono>
      {q.context ? <Text style={{ color: t.muted, fontSize: 13.5 }}>{q.context}</Text> : null}
      {item && (
        <Pressable onPress={() => router.push(`/item/${q.repoId}/${item.number}?pr=${isPr ? 1 : 0}`)} style={({ pressed }) => [st.item, { borderColor: t.separator, opacity: pressed ? 0.7 : 1 }]}>
          <Icon name={isPr ? 'arrow.triangle.pull' : 'smallcircle.filled.circle'} size={16} color={t.primary} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 15, fontWeight: '500' }} numberOfLines={2}>
              #{item.number} {item.title}
            </Text>
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              {checks && (checks.failed ? <Badge tone="error">{checks.failed} failing</Badge> : checks.pending ? <Badge tone="warning">Checks running</Badge> : checks.passed ? <Badge tone="success">Checks pass</Badge> : null)}
              {pr && hasConflicts(pr) && <Badge tone="error">Conflicts</Badge>}
              {pr?.isDraft && <Badge tone="ghost">Draft</Badge>}
              {task && <Badge tone="neutral">Task #{task.id}</Badge>}
            </View>
          </View>
          <Icon name="chevron.right" size={13} color={t.faint} />
        </Pressable>
      )}
      {note && (
        <View style={{ gap: 6 }}>
          <Label style={{ marginLeft: 0, marginBottom: 0 }}>What Claude said</Label>
          <View style={[st.box, { borderColor: t.separator }]}>
            <Markdown repo={repo}>{note}</Markdown>
          </View>
        </View>
      )}
      {rules.length > 0 && (
        <Text style={{ color: t.faint, fontSize: 13, lineHeight: 18 }}>
          Always allow lets agents run {rules.map((r) => `${r} …`).join(', ')} without this check from now on. Pushes to main stay blocked.
        </Text>
      )}
      <View style={st.answers}>
        <Button kind="primary" icon="checkmark" title="Allow and retry" onPress={() => answer(q, { kind: 'allow' })} />
        {rules.length > 0 && <Button icon="checkmark.shield" title="Always allow" onPress={() => answer(q, { kind: 'allow', always: rules })} />}
        <Button kind="plain" title="Dismiss" onPress={() => answer(q, { kind: 'deny', message: '' })} />
      </View>
    </View>
  )
}

/** `inSession` leaves out the line that leads to the session (the card is shown in it). */
export const QuestionCard = memo(function QuestionCard({ q, inSession = false }: { q: Question; inSession?: boolean }) {
  const t = useTheme()
  const session = useFleet((s) => s.sessions.find((x) => x.id === q.sessionId))
  const repo = useFleet((s) => s.repos.find((r) => r.id === q.repoId))
  return (
    <Card style={[st.card, { borderColor: `${t.warning}55` }]}>
      <View style={st.head}>
        <Icon name={QUESTION_ICON[q.kind]} size={17} color={t.warning} />
        <Text style={{ color: t.warning, fontWeight: '700', fontSize: 15 }}>{QUESTION_KIND_LABEL[q.kind]}</Text>
        {q.kind === 'permission' && <Badge tone="neutral">{q.toolName}</Badge>}
        <Text style={{ color: t.faint, marginLeft: 'auto', fontSize: 13 }}>{ago(q.createdAt)}</Text>
      </View>
      {!inSession && session && (
        <Pressable onPress={() => router.push(`/session/${session.id}`)}>
          <Text style={{ color: t.muted, fontSize: 13.5, marginBottom: 14 }} numberOfLines={1}>
            <Text style={{ color: t.primary }}>{session.title}</Text>
            {repo ? ` · ${repo.name}` : ''}
            {q.taskId != null ? ` · task #${q.taskId}` : ''}
          </Text>
        </Pressable>
      )}
      {q.kind === 'question' && <Choices q={q} t={t} />}
      {q.kind === 'plan' && <Plan q={q} t={t} repo={repo?.github} />}
      {q.kind === 'permission' && <Permission q={q} t={t} />}
      {q.kind === 'review' && <Review q={q} t={t} repo={repo?.github} />}
      {q.kind === 'blocked' && <Blocked q={q} t={t} repo={repo?.github} />}
    </Card>
  )
})

const st = StyleSheet.create({
  card: { padding: PAD, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 6 },
  question: { fontSize: 16, fontWeight: '600', lineHeight: 22 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderWidth: 1, borderRadius: 14, borderCurve: 'continuous' },
  field: { fontSize: 15.5, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14, borderCurve: 'continuous' },
  mono: { fontFamily: MONO, fontSize: 12.5, lineHeight: 18, padding: 12, borderRadius: 12, overflow: 'hidden' },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, borderCurve: 'continuous', padding: 14 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, borderCurve: 'continuous' },
  answers: { gap: 8, marginTop: 4 },
})
