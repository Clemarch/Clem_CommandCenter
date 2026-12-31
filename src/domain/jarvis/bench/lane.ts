/**
 * Banc d'essai (V0.75), côté exécution : chaque cas suit exactement le chemin de l'app (barre de Jarvis ou Inbox), sur une base
 * à part. Les actions décidées sont relevées, jamais exécutées ; seul l'appel à l'IA sort de l'appareil.
 */
import { CockpitDB } from '../../../db/schema'
import { uid } from '../../../lib/ids'
import { currentDb } from '../../actions'
import type { SyncConfig } from '../../../bridge/mailbox'
import type { AiEngine } from '../aiNet'
import { answerQuestion, isQuestionFor } from '../answer'
import { runPendingJarvisInbox } from '../inbox'
import { getJournal } from '../journal'
import type { Advice } from '../advice'
import type { Target } from '../focused'
import type { Command } from '../parse'
import { runJarvis, shortReply, watchCommands } from '../run'
import { seedWorld, type BenchCase } from './cases'
import { factsOf, namesOf, score, type Fact } from './facts'

export type LaneFail = 'network' | 'timeout' | 'server' | 'refused' | 'bug'
export interface CaseResult { id: string; action: boolean; right: number; asked: number; wrong: string[]; got: Fact[]; ms: number; ai: number; sure: boolean; fail?: LaneFail; said?: string }
export interface LaneOpts { cfg: SyncConfig | null; engine: AiEngine; /** Remet l'horloge sur le jour de l'essai. */ clock: (at?: string) => void; /** Copie de tes données, pour tes exemples. */ mine?: (db: CockpitDB, before?: string) => Promise<void> }

const same = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Le réseau pendant l'essai : l'IA seulement ; les pages des liens sont celles du cas ; tout le reste est refusé. */
export function guardedFetch(real: typeof fetch, c: () => BenchCase | null, seen: { ai: number; fail?: LaneFail }): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const path = (() => { try { return new URL(url).pathname } catch { return url } })()
    if (path.endsWith('/read')) { const p = c()?.page; return p ? new Response(JSON.stringify(p), { headers: { 'Content-Type': 'application/json' } }) : new Response('', { status: 404 }) }
    const sent = init?.method === 'POST' && path.endsWith('/ai/chat') ? JSON.parse(String(init.body)) as { search?: boolean } : null
    // Les lieux sont inventés : les chercher sur le web coûterait sans rien mesurer
    if (!sent || sent.search) return new Response('', { status: 404 })
    seen.ai++
    try {
      const r = await real(input, { ...init, body: JSON.stringify({ ...sent, bench: true }) })
      seen.fail = r.ok ? undefined : r.status === 504 ? 'timeout' : r.status >= 500 && r.status !== 503 ? 'server' : 'refused'
      return r
    } catch (e) {
      seen.fail = init?.signal?.aborted ? 'timeout' : 'network'
      throw e
    }
  }) as typeof fetch
}

export async function runCase(c: BenchCase, o: LaneOpts, seen: { ai: number; fail?: LaneFail }): Promise<CaseResult> {
  const db = currentDb()
  o.clock(c.mine ? c.at : undefined)
  if (c.mine && o.mine) await o.mine(db, c.at)
  else await seedWorld(db)
  await db.meta.bulkPut([...(o.cfg ? [{ key: 'syncUrl', value: o.cfg.url }, { key: 'syncToken', value: o.cfg.token }] : []), { key: 'aiEngine', value: o.engine }, { key: 'aiReadNotes', value: true }])
  const names = await namesOf(db)
  const known = new Set((await db.notes.toCollection().primaryKeys()) as string[])
  seen.ai = 0
  seen.fail = undefined
  const cmds: Command[] = []
  const stop = watchCommands((x) => cmds.push(x))
  const t0 = performance.now()
  let got: Fact[] = []
  let sure = true
  let answer: string | undefined
  let advice: Advice | undefined
  let offers = 0
  let bug = false
  try {
    if (c.via === 'inbox') {
      const id = uid()
      const now = new Date().toISOString()
      await db.inbox.add({ id, kind: c.item!.kind, text: c.item!.text, ...(c.item!.url ? { url: c.item!.url } : {}), source: 'reminders', status: 'new', createdAt: now, updatedAt: now, ...(c.item!.kind === 'photo' ? { transcribeTried: true } : {}) })
      const [r] = await runPendingJarvisInbox(id)
      const plan = (await db.inbox.get(id))?.aiPlan
      if (!cmds.length && plan) { cmds.push(...(plan.commands as Command[])); sure = false }
      if (!cmds.length && r?.question) got = [{ do: 'question' }]
    } else if (shortReply(c.said) === null && await isQuestionFor(c.said)) {
      got = [{ do: 'question' }]
      // Les objets cités sous la réponse en font partie
      if (c.says || c.steps) { const a = await answerQuestion(c.said, {}); answer = [a.reply ?? a.text, ...a.items.map((i) => i.label)].join('\n'); advice = a.advice; offers = a.actions.length }
    } else {
      const r = await runJarvis(c.said, { fallback: 'ask', ...(c.focus ? { focus: c.focus as Target[] } : {}), ...(c.attached ? { attached: c.attached } : {}) })
      const plan = r.pending?.[0]?.commands
      if (!cmds.length && plan) { cmds.push(...plan); sure = false }
      else if (!cmds.length && r.clarify) got = [{ do: 'ask', text: r.clarify.question }]
      if (!cmds.length && (await getJournal()).some((e) => e.source === 'digest')) got = [{ do: 'digest' }]
    }
  } catch { bug = true } finally { stop() }
  const ms = Math.round(performance.now() - t0)
  if (cmds.length) got = factsOf(cmds, names)
  // Une « note rapide » s'écrit sans passer par une commande
  if (!got.length) got = (await db.notes.filter((n) => !known.has(n.id)).toArray()).map((n) => ({ do: 'note', title: n.title, text: `${n.title}\n${n.body}`, project: null }))
  const s = score(c.want, got, c.may)
  if (c.says && s.action) {
    s.asked += c.says.length
    const ok = c.says.filter((w) => w.split('|').some((x) => same(answer ?? '').includes(same(x)))).length
    s.right += ok
    if (ok < c.says.length) s.wrong.push('réponse')
  }
  if (c.steps && s.action) {
    // Des étapes, ce qui est gardé dans le bon ordre, et aucune action non demandée
    const kept = (advice?.steps ?? []).flatMap((x) => (x.kept ? [same(x.kept.label)] : []))
    const at = c.steps.map((w) => kept.findIndex((l) => w.split('|').some((x) => l.includes(same(x)))))
    const checks = [Boolean(advice?.steps.length), at.every((i, n) => i >= 0 && (!n || i > at[n - 1])), !offers]
    s.asked += checks.length
    s.right += checks.filter(Boolean).length
    if (!checks[0]) s.wrong.push('étapes')
    if (!checks[1]) s.wrong.push('ordre')
    if (!checks[2]) s.wrong.push('action non demandée')
  }
  return { id: c.id, ...s, got, ms, ai: seen.ai, sure, ...(bug ? { fail: 'bug' as const } : seen.fail ? { fail: seen.fail } : {}), ...(answer ? { said: answer.slice(0, 200) } : {}) }
}

/** Ce que l'IA voit de tes données, copié dans la base d'essai, sans ce qui a été créé depuis l'exemple. */
export async function copyMine(from: CockpitDB, to: CockpitDB, before?: string): Promise<void> {
  const META = ['calendar', 'calendarList', 'calDefault', 'calShared', 'jarvisMemory', 'jarvisLessons', 'jarvisRules', 'choiceRules', 'wordRules', 'docs', 'trips', 'aiReadNotes']
  await Promise.all(to.tables.map((t) => t.clear()))
  for (const name of ['projects', 'lists', 'listItems', 'tasks', 'notes', 'resolutions'] as const) {
    const rows = await from.table(name).filter((x: { createdAt: string; deletedAt?: string }) => !x.deletedAt && (!before || x.createdAt < before)).toArray()
    await to.table(name).bulkAdd(rows)
  }
  await to.meta.bulkPut((await from.meta.bulkGet(META)).flatMap((m) => (m ? [m] : [])))
}
