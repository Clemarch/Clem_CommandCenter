import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { working } from '../../lib/busy'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { asksKey, refreshAsks } from '../../domain/jarvis/asks'
import { aiEnabled, OPT_YES, QUICK, quickTaskReply, runJarvis, type AttachedContent, type JarvisResult } from '../../domain/jarvis/run'
import { CHECK_SEE } from '../../domain/jarvis/checkup'
import { getSyncConfig } from '../../bridge/mailbox'
import { useNav, type Screen } from '../../app/nav'
import { answerQuestion, type Answer, type AnswerItem, type Mention, type Turn } from '../../domain/jarvis/answer'
import { TYPE_LABEL } from '../../domain/rules/graph'
import type { Command } from '../../domain/jarvis/parse'
import { JarvisBar, useJarvisToast } from './JarvisBar'
import { liveProposal } from '../../domain/jarvis/linked'
import { AdviceSteps } from './AdviceSteps'
import { refinesAdvice } from '../../domain/jarvis/adviceAsk'
import { ProposalLines } from './ProposalLines'
import { useToast } from '../../ui/Toast'
import { uid } from '../../lib/ids'
import { addJournal, canUndoLater, clearJournal, getJournal, patchJournal, undoJournal, undoJournalPart, type Attached, type JournalEntry } from '../../domain/jarvis/journal'

/**
 * Discussion avec Jarvis (V0.18) : l'historique complet (commandes et questions) est gardé dans la base,
 * même app fermée. Les réponses riches (éléments, boutons) restent en mémoire pendant la session.
 */
interface Pending { id: string; q: string; at: string; focus?: Mention[]; work?: boolean; attached?: Attached; /** V0.75 : la réponse déjà écrite. */ partial?: string }
let pending: Pending[] = []
const rich = new Map<string, { a: Answer; done?: Record<number, boolean> }>()
let open = false
/** Ouverture en cours : ce qui a été fait depuis garde son « Annuler » quand on ferme. */
let openedAt = ''
let page: { type: 'task' | 'note' | 'project'; id: string } | undefined
let prefill: { text: string; focus?: Mention[]; n: number } | undefined
const subs = new Set<() => void>()
let keys = false
let snapshot = { pending, open, page, prefill, keys, v: 0 }
const emit = () => { snapshot = { pending, open, page, prefill, keys, v: snapshot.v + 1 }; subs.forEach((f) => f()) }
const store = { subscribe: (f: () => void) => { subs.add(f); return () => subs.delete(f) }, get: () => snapshot }

/** Ouvre la discussion (avec l'objet de la page ouverte cité d'office). */
/** La discussion est ouverte : la réponse s'y lit, pas besoin de bandeau. */
export const isJarvisOpen = () => open

let wantMic = false
let wantKeys = false
/**
 * Ouvre la discussion (V0.23) : `keyboard` ouvre le clavier dans le champ, `listen` démarre le micro.
 * Le choix revient toujours à l'utilisateur : le bouton Jarvis ouvre le clavier, le bouton micro dicte.
 */
export function openJarvis(opts: { page?: typeof page; listen?: boolean; keyboard?: boolean; prefill?: string } = {}): void {
  if (!open) openedAt = new Date().toISOString()
  open = true
  page = opts.page
  if (opts.prefill) prefill = { text: opts.prefill, n: (prefill?.n ?? 0) + 1 }
  wantMic = Boolean(opts.listen)
  wantKeys = Boolean(opts.keyboard) && !opts.listen
  keys = wantKeys
  if (wantKeys) primeKeyboard()
  emit()
}
/**
 * iOS n'ouvre le clavier que si un champ reçoit le focus pendant le toucher lui-même. On donne donc le focus
 * tout de suite à un champ invisible ; le vrai champ de Jarvis le reprend dès qu'il apparaît, clavier ouvert.
 */
export function primeKeyboard(): void {
  if (typeof document === 'undefined') return
  let el = document.getElementById('kbd-primer') as HTMLInputElement | null
  if (!el) {
    el = document.createElement('input')
    el.id = 'kbd-primer'
    el.setAttribute('aria-hidden', 'true')
    el.tabIndex = -1
    el.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0;pointer-events:none'
    document.body.appendChild(el)
  }
  el.focus()
}
/** Le micro doit-il démarrer à l'ouverture ? (une seule fois) */
export function consumeMic(): boolean {
  const w = wantMic
  wantMic = false
  return w
}

/** Mémoire de la conversation (V0.25) : les 4 derniers échanges, avec leurs pièces jointes, pour les questions de suite. */
async function history(): Promise<Turn[]> {
  const j = (await getJournal()).slice(-4)
  return j.flatMap((e) => [{ role: 'user' as const, content: `${e.attached ? `[${e.attached.label}] ` : ''}${e.said}` }, { role: 'assistant' as const, content: e.reply }])
}

const trace = (a?: AttachedContent): Attached | undefined => (a ? { kind: a.kind, label: a.label, ...(a.url ? { url: a.url } : {}), ...(a.noteId ? { noteId: a.noteId } : {}) } : undefined)

/** Une commande part : la discussion montre tout de suite « je m'en occupe » (V0.20). */
export function beginWork(q: string, focus?: Mention[], attached?: AttachedContent): string {
  const t = trace(attached)
  const e: Pending = { id: uid(), q, at: new Date().toISOString(), work: true, ...(focus?.length ? { focus } : {}), ...(t ? { attached: t } : {}) }
  pending = [...pending, e]
  emit()
  return e.id
}
export function endWork(id: string): void {
  pending = pending.filter((x) => x.id !== id)
  emit()
}

/** Réponse à une question de Jarvis (V0.21, unifiée en V0.23) : le même chemin que « ok » ou « la 2 » tapés. */
export async function answerClarify(e: JournalEntry, option: string, goSuivi: () => void): Promise<JarvisResult | undefined> {
  if (e.source === 'check' && option === CHECK_SEE) {
    await patchJournal(e.id, { clarify: { ...e.clarify!, answered: option } })
    goSuivi()
    return undefined
  }
  const w = beginWork(option, e.focus as Mention[] | undefined)
  try { return await runJarvis(option, { answer: e.id, keepIfMissed: false }) } finally { endWork(w) }
}

/** Écran de revue (V0.23) : une case par action proposée, toutes cochées au départ. */
export function Review({ e, onSee, onResult }: { e: JournalEntry; onSee: () => void; onResult?: (r: JarvisResult | undefined) => void }) {
  const lines = e.clarify!.review!
  // Une proposition sans ses actions (très ancienne) reste lisible, sans correction possible
  const commands = (e.pending?.[0]?.commands.length === lines.length ? e.pending[0].commands : lines.map(() => ({ kind: 'tidy' }))) as Command[]
  const inboxId = e.pending?.[0]?.inboxId
  // V1.01 : ce qui existe déjà, ou qu'une autre proposition crée, n'est plus proposé
  const live = useLiveQuery(() => liveProposal({ commands, lines, summary: lines.join(' + ') }, inboxId), [e], null)
  const now = live?.commands.length === lines.length ? live : { commands, shown: lines.map((_, i) => i), notes: [] }
  const [on, setOn] = useState<boolean[]>(() => lines.map(() => true))
  // Une correction peut retirer une ligne devenue inutile (« Créer le projet … »)
  if (on.length !== lines.length) setOn(lines.map(() => true))
  const n = now.shown.filter((i) => on[i]).length
  const all = n === now.shown.length
  const apply = async () => {
    const pick = all ? lines.map((_, i) => i) : now.shown.filter((i) => on[i])
    const w = beginWork(all ? OPT_YES : `Seulement ${n} sur ${now.shown.length}`, e.focus as Mention[] | undefined)
    try {
      const r = await runJarvis(OPT_YES, { answer: e.id, keepIfMissed: false, pick })
      onResult?.(r)
    } finally { endWork(w) }
  }
  return (
    <div className="rounded-2xl bg-bg-2 p-2">
      <ProposalLines commands={now.commands} at={{ journalId: e.id }} lines={lines} row={(i, content) => now.shown.includes(i) && (
        <label className="flex min-h-[44px] items-center gap-3 rounded-xl px-2 py-1.5 text-[14.5px] active:bg-bg-3">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={on[i] ?? true} onChange={() => setOn(on.map((v, j) => (j === i ? !v : v)))} />
          <span className={`min-w-0 [overflow-wrap:anywhere] ${on[i] ? '' : 'text-ink-3 line-through opacity-60'}`}>{content}</span>
        </label>
      )} />
      {now.notes.map((x) => <p key={x} className="px-2 py-1 text-[13.5px] leading-snug text-ink-2">{x}</p>)}
      <div className="mt-1 grid grid-cols-2 gap-2">
        <button disabled={!n} onClick={() => void apply()} className="rounded-xl bg-accent px-3 py-2.5 text-[14.5px] font-semibold text-accent-ink disabled:opacity-40">
          {all ? 'Tout appliquer' : `Appliquer ${n}`}
        </button>
        <button onClick={() => void answerClarify(e, 'Non', onSee).then(onResult)} className="rounded-xl bg-accent/15 px-3 py-2.5 text-[14.5px] font-semibold text-accent">Rien</button>
      </div>
    </div>
  )
}

/** V0.75 : une seule action proposée : ses objets se touchent dans la phrase même. */
export function ReplyText({ e, text }: { e: JournalEntry; text: string }) {
  const plan = e.clarify && !e.clarify.answered && e.pending?.length === 1 && e.pending[0].commands.length === 1 ? e.pending[0] : undefined
  const at = plan ? text.indexOf(plan.summary) : -1
  if (!plan || at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<ProposalLines commands={plan.commands as Command[]} at={{ journalId: e.id }} lines={[plan.summary]} row={(_, content) => content} />{text.slice(at + plan.summary.length)}</>
}

/** Pose une question à Jarvis et ouvre la discussion. */
export async function askJarvis(q: string, opts: { preferAi?: boolean; focus?: Mention[]; attached?: AttachedContent } = {}): Promise<void> {
  const h = await history()
  const t = trace(opts.attached)
  const e: Pending = { id: uid(), q, at: new Date().toISOString(), ...(opts.focus?.length ? { focus: opts.focus } : {}), ...(t ? { attached: t } : {}) }
  pending = [...pending, e]
  if (!open) openedAt = e.at
  open = true
  emit()
  let a: Answer
  let failed = false
  try { a = await working('Jarvis réfléchit…', () => answerQuestion(q, { history: h, preferAi: opts.preferAi, focus: opts.focus, onText: (partial) => { pending = pending.map((x) => (x.id === e.id ? { ...x, partial } : x)); emit() }, ...(opts.attached ? { attached: `${opts.attached.label}\n${opts.attached.text}` } : {}) })) } catch (err) {
    failed = true
    a = { intent: 'none', text: `Je n’ai pas pu répondre : ${err instanceof Error ? err.message : 'erreur'}`, items: [], actions: [] }
  }
  rich.set(e.id, { a })
  // V1.02 : il a répondu en toutes lettres à la question d'un conseil : ses boutons s'effacent
  const before = (await getJournal()).at(-1)
  if (a.advice && before?.advice && before.clarify && !before.clarify.answered && refinesAdvice(q, before, new Date(e.at))) await patchJournal(before.id, { clarify: { ...before.clarify, answered: q } })
  await addJournal({ id: e.id, at: e.at, said: q, kind: 'question', reply: a.warning ? `⚠️ ${a.warning}\n${a.reply ?? a.text}` : a.reply ?? a.text, ok: !failed, ...(a.advice ? { advice: a.advice, ...(a.advice.ask ? { clarify: a.advice.ask } : {}) } : {}), ...(a.ai ? { ai: true } : {}), ...(e.focus ? { focus: e.focus } : {}), ...(t ? { attached: t } : {}), ...(a.warning ? { warning: a.warning } : {}) })
  pending = pending.filter((x) => x.id !== e.id)
  emit()
}

export function screenOf(it: Pick<AnswerItem, 'type' | 'id' | 'doc'>): Screen | 'suivi' {
  if (it.doc) return { kind: 'doc', id: it.doc.id, ...(it.doc.page ? { page: it.doc.page } : {}) }
  switch (it.type) {
    case 'task': return { kind: 'task', id: it.id }
    case 'note': return { kind: 'note', id: it.id }
    case 'project': return { kind: 'project', id: it.id }
    case 'list': return { kind: 'list', id: it.id }
    default: return 'suivi'
  }
}

/** L'écran de l'objet créé ou modifié par une action. */
export async function touchedScreen(t: NonNullable<JournalEntry['touched']>): Promise<Screen | undefined> {
  if (t.type === 'task' || t.type === 'note' || t.type === 'project' || t.type === 'list') return { kind: t.type, id: t.id }
  if (t.type !== 'listItem') return undefined
  const it = await db.listItems.get(t.id)
  return it ? { kind: 'list', id: it.listId } : { kind: 'inbox' }
}

const ICON: Record<AnswerItem['type'], string> = { task: '☐', note: '✎', resolution: '◎', project: '◆', list: '≡' }

export function ItemChip({ it, onGo }: { it: AnswerItem; onGo: () => void }) {
  const { push, setTab } = useNav()
  return (
    <button onClick={() => { onGo(); const s = screenOf(it); if (s === 'suivi') setTab('suivi'); else push(s) }} className="flex w-full items-center gap-2 rounded-xl border border-line bg-bg-2 px-3 py-2 text-left active:opacity-70">
      <span className="w-4 shrink-0 text-center text-ink-3" aria-hidden>{it.doc ? '📄' : ICON[it.type]}</span>
      <span className="min-w-0 flex-1 wrap-anywhere text-[14.5px]">{it.label}</span>
      <span className="max-w-[40%] shrink-0 text-right text-[12px] text-ink-3 wrap-anywhere">{it.detail ?? (it.doc ? 'document' : TYPE_LABEL[it.type])}</span>
    </button>
  )
}

const when = (iso: string) => {
  const d = new Date(iso)
  const now = new Date()
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return t
  const y = new Date(now); y.setDate(y.getDate() - 1)
  return d.toDateString() === y.toDateString() ? `hier ${t}` : `${d.getDate()}/${d.getMonth() + 1} ${t}`
}

/** D'où vient l'entrée (V0.21) : tout passe par Jarvis, et se retrouve ici. */
const SRC: Record<string, string> = { shortcut: 'via raccourci', siri: 'via Siri', share: 'via partage', capture: 'capture', trip: 'carnet de voyage', auto: 'rangé tout seul', check: 'contrôle', calendar: 'Calendrier', replan: 'imprévu', digest: 'digest', briefing: 'briefing' }

/** Bulle de l'utilisateur : objets cités, pièce jointe, texte. */
function UserBubble({ said, focus, attached, onOpen }: { said: string; focus?: Array<{ label: string }>; attached?: Attached; onOpen: (a: Attached) => void }) {
  return (
    <div className="ml-10 flex flex-col items-end gap-1">
      {attached && (
        <button onClick={() => onOpen(attached)} className="flex max-w-full items-center gap-1.5 rounded-xl border border-line bg-bg-2 px-2.5 py-1.5 text-[13px] font-semibold text-ink-2 active:opacity-70">
          <span aria-hidden>{attached.kind === 'pdf' ? '📄' : attached.kind === 'image' ? '🖼️' : '🔗'}</span>
          <span className="wrap-anywhere">{attached.label}</span>
        </button>
      )}
      <div className="max-w-full whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-[15px] text-accent-ink [overflow-wrap:anywhere]">
        {focus?.length ? <span className="mr-1 font-semibold opacity-90">{focus.map((f) => `@${f.label}`).join(' ')}</span> : null}{said}
      </div>
    </div>
  )
}

/** Trois points qui battent : Jarvis travaille. */
const Typing = ({ label }: { label: string }) => (
  <div className="mr-10 flex items-center gap-2 rounded-2xl rounded-bl-md bg-bg-2 px-3.5 py-2.5 text-[14.5px] text-ink-3" role="status" aria-live="polite">
    <span className="flex gap-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" style={{ animationDelay: `${i * 120}ms` }} />)}</span>
    {label}
  </div>
)

/** Dernière action annulable faite depuis l'ouverture (et il y a moins d'une minute). */
export async function undoOnClose(since: string, now = Date.now()): Promise<JournalEntry | undefined> {
  const last = (await getJournal().catch(() => [] as JournalEntry[])).at(-1)
  if (!last || !since || last.at < since || now - Date.parse(last.at) > 60_000 || !canUndoLater(last)) return undefined
  return last
}

/** État de l'IA et demandes gardées hors réseau, en une ligne (vide si tout va bien). */
export function useAiStatus(refresh?: unknown): string {
  // État de l'IA, visible : sans elle, Jarvis ne comprend que les phrases « carrées »
  return useLiveQuery(async () => {
    const [on, paused, box] = await Promise.all([aiEnabled(), db.meta.get('aiPausedUntil'), getSyncConfig()])
    const until = paused?.value as string | undefined
    if (!on) return 'IA coupée (Réglages › Jarvis)'
    if (!box) return 'IA indisponible : boîte aux lettres non réglée'
    if (until && until > new Date().toISOString()) return `IA en pause jusqu’à ${new Date(until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
    const waiting = ((await db.meta.get('jarvisQueue'))?.value as unknown[] | undefined)?.length ?? 0
    const wait = waiting ? ` · ${waiting} demande${waiting > 1 ? 's' : ''} en attente du réseau` : ''
    return typeof navigator !== 'undefined' && navigator.onLine === false ? `Hors ligne : Jarvis local seulement${wait}` : wait.slice(3)
  }, [refresh], '')
}

/** V0.91 : les actions d'un lot sont listées dessous ; ce que Jarvis dit en plus (« Pas fait : … », ses doutes) reste lisible. */
const withParts = (reply: string, parts: string[]): string => {
  const head = `${parts.length} actions`
  const batch = `${head} · ${parts.join(' · ')}`
  return reply.includes(batch) ? [reply.replace(batch, '').replace(/^Jarvis IA · /, '').replace(/\n{2,}/g, '\n').trim(), `${head} :`].filter(Boolean).join('\n') : `${head} :`
}

export function JarvisChat() {
  const snap = useSyncExternalStore(store.subscribe, store.get)
  const journal = useLiveQuery(getJournal, [], [] as JournalEntry[])
  const ai = useAiStatus(snap.open)
  const show = useJarvisToast()
  const toast = useToast()
  const { push, setTab, stack } = useNav()
  const [q, setQ] = useState('')
  // V0.91 : une tâche validée, supprimée ou déplacée ferme ou corrige les questions de Jarvis qui la proposaient encore
  const asking = useLiveQuery(asksKey, [], '')
  useEffect(() => { if (asking) void refreshAsks() }, [asking])
  // Stable : le panneau fige la page dessous une seule fois (pas à chaque rendu, ce qui faisait sauter iOS)
  const toastRef = useRef(toast)
  toastRef.current = toast
  const close = useCallback(() => {
    open = false
    prefill = undefined
    emit()
    // V0.42.1 : la dernière action faite pendant la discussion garde son « Annuler » une fois fermée
    void undoOnClose(openedAt).then((e) => {
      const t = toastRef.current
      if (e && !isJarvisOpen()) t.show(e.reply.replace(/^Jarvis IA · /, ''), { undo: async () => { const r = await undoJournal(e.id); t.show(r.message) } })
    })
  }, [])

  const run = async (id: string, i: number) => {
    const r = rich.get(id)
    if (!r) return
    const res = await r.a.actions[i].run()
    r.done = { ...r.done, [i]: res.ok }
    emit()
    // V0.68 : une question à cocher est déjà dans la discussion, le bandeau la cacherait
    if (!res.clarify) show(res)
  }
  const undo = async (e: JournalEntry) => {
    const r = await undoJournal(e.id)
    toast.show(r.message)
  }
  /** « Pas ça » : on défait (si possible) et la phrase revient dans le champ pour la reformuler. */
  const notThat = async (e: JournalEntry) => {
    if (canUndoLater(e)) await undoJournal(e.id)
    prefill = { text: e.said, focus: e.focus as Mention[] | undefined, n: (prefill?.n ?? 0) + 1 }
    emit()
    toast.show(canUndoLater(e) ? 'Défait. Reformule, ou précise ce que tu voulais : Jarvis retiendra la leçon' : 'Reformule, ou précise ce que tu voulais')
  }
  const openTouched = (e: JournalEntry) => {
    const t = e.touched
    if (!t) return
    close()
    void touchedScreen(t).then((s) => { if (s) push(s) })
  }
  const openAttached = (a: Attached) => {
    if (a.kind === 'pdf' && a.noteId) { close(); push({ kind: 'note', id: a.noteId }); return }
    if (a.url) window.open(a.url, '_blank', 'noopener')
  }
  /** V0.75 : cet échange est juste : il rejoint le banc d'essai, sur cet appareil seulement. */
  const keepExample = async (e: JournalEntry) => { const { keepExchange } = await import('../../domain/jarvis/bench'); toast.show((await keepExchange(e)).message) }
  const retry = (e: JournalEntry) => { void askJarvis(e.said, { preferAi: true, ...(e.focus ? { focus: e.focus as Mention[] } : {}) }) }

  // Réponses rapides : seulement sous le dernier message qui a touché une tâche encore ouverte
  const touchedIds = journal.flatMap((e) => (e.touched?.type === 'task' ? [e.touched.id] : []))
  const openTasks = useLiveQuery(async () => new Set((await db.tasks.bulkGet([...new Set(touchedIds)])).flatMap((t) => (t && t.status !== 'done' ? [t.id] : []))), [touchedIds.join(',')], new Set<string>())
  const lastTouch = new Map<string, string>()
  for (const e of journal) if (e.touched?.type === 'task' && !e.undoneAt) lastTouch.set(e.touched.id, e.id)
  const norm = (x: string) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const shown = q.trim() ? journal.filter((e) => norm(`${e.said} ${e.reply} ${e.focus?.map((f) => f.label).join(' ') ?? ''} ${e.attached?.label ?? ''}`).includes(norm(q.trim()))) : journal
  const last = journal[journal.length - 1]
  // V0.26 : événements validés pas encore dans le Calendrier de l'iPhone (le script Scriptable les crée)
  const toIos = useLiveQuery(async () => (await import('../../domain/calendar')).getDrafts().then((ds) => ds.filter((d) => !d.taskId && !d.id.startsWith('deep:') && (d.status === 'pending' || d.status === 'remove' || d.status === 'draft' || d.status === 'error')).length).catch(() => 0), [journal.length], 0)
  const lastEvent = [...journal].reverse().find((e) => e.ok && !e.undoneAt && e.kinds?.some((k) => k === 'event' || k === 'eventEdit' || k === 'eventDelete'))?.id
  const sendToIos = async () => { const { sendNow } = await import('../calendar/sendNow'); await sendNow((m) => toast.show(m), { confirmDrafts: true }) }

  return (
    <JarvisPanel open={snap.open} onClose={close} onActivity={() => { close(); if (stack[stack.length - 1]?.kind !== 'jarvis') push({ kind: 'jarvis' }) }} follow={`${journal.length}:${snap.pending.length}:${Math.floor((snap.pending.at(-1)?.partial?.length ?? 0) / 40)}:${last?.id ?? ''}:${last?.clarify?.answered ?? ''}`} mine={snap.pending.length} top={last?.advice && last.at >= openedAt ? last.id : undefined} footer={
      <>
        {snap.open && <JarvisBar chat key={`${snap.page?.id ?? 'x'}-${snap.prefill?.n ?? 0}`} page={snap.page} seed={snap.prefill?.focus} prefill={snap.prefill?.text} autoFocus={Boolean(snap.prefill) || snap.keys} />}
        <div className="mt-1 flex items-center justify-between px-1 text-[12px] text-ink-3">
          <span>{ai ? <span className="font-semibold text-[color:var(--c-lv2)]">{ai}</span> : journal.length ? `${journal.length} échange${journal.length > 1 ? 's' : ''} gardé${journal.length > 1 ? 's' : ''}` : ''}</span>
          {journal.length > 0 && <button className="tap -my-3 shrink-0 whitespace-nowrap px-1" onClick={() => void clearJournal()}>Effacer l’historique</button>}
        </div>
      </>
    }>
      <div className="space-y-3 pb-2">
        {journal.length >= 8 && (
          <input type="search" className="field w-full !py-2 text-[14.5px]" placeholder="Chercher dans l’historique" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher dans l’historique de Jarvis" />
        )}
        {q.trim() && !shown.length && <p className="px-1 text-[14px] text-ink-3">Rien trouvé pour « {q.trim()} ».</p>}
        {journal.length === 0 && snap.pending.length === 0 && (
          <div className="space-y-2 px-1 text-[14px] text-ink-3">
            <p>Écris ou dicte comme tu parles : Jarvis retrouve seul la tâche, la note ou le projet dont tu parles, lit tes notes et tes PDF, et te prévient si ta demande ne colle pas avec tes projets.</p>
            <p>Colle un lien (site, Instagram) ou joins un PDF avec 📎 : il en tire les événements et les tâches utiles. Chaque action garde un « Annuler ».</p>
          </div>
        )}
        {shown.map((e) => {
          const r = rich.get(e.id)
          const undone = Boolean(e.undoneAt)
          const reviewing = Boolean(e.clarify?.review && !e.clarify.answered)
          let reply = (e.parts && e.parts.length > 1 && !undone && canUndoLater(e) && e.snapshots?.some((x) => x.part !== undefined) ? withParts(e.reply, e.parts) : reviewing ? e.reply.split('\n').filter((l) => !l.startsWith('• ')).join('\n').replace(/ :$/m, ', à cocher :') : e.reply).replace(/^Jarvis IA · /, '')
          if (e.advice) reply = e.advice.intro ?? ''
          if (e.warning) reply = reply.replace(`⚠️ ${e.warning}`, '').replace(/^\s+/, '')
          return (
            <div key={e.id} data-entry={e.id} className="space-y-1.5">
              <UserBubble said={e.said} focus={e.focus} attached={e.attached} onOpen={openAttached} />
              <div className="mr-4 space-y-1.5">
                {e.warning && (
                  <div className="rounded-2xl border border-[color:var(--c-lv2)] bg-[color-mix(in_srgb,var(--c-lv2)_12%,var(--c-bg-2))] px-3.5 py-2.5 text-[14.5px] leading-snug [overflow-wrap:anywhere]" role="alert">
                    <div className="mb-0.5 text-[12px] font-bold uppercase tracking-wide text-[color:var(--c-lv2)]">⚠️ Ça ne colle pas</div>
                    {e.warning}
                  </div>
                )}
                {reply && (
                  <div className={`whitespace-pre-line rounded-2xl rounded-bl-md px-3.5 py-2.5 text-[15px] leading-snug [overflow-wrap:anywhere] ${e.ok || e.warning || (e.clarify && !e.clarify.answered) ? 'bg-bg-2' : 'bg-[color-mix(in_srgb,var(--c-lv2)_14%,var(--c-bg-2))]'}`}>
                    <span className={undone ? 'line-through opacity-60' : ''}><ReplyText e={e} text={reply} /></span>
                    <span className="ml-1.5 align-middle text-[11px] text-ink-3">· {when(e.at)}{e.source && SRC[e.source] ? ` · ${SRC[e.source]}` : ''}{e.ai ? ' · IA' : ''}{undone ? ' · annulé' : ''}</span>
                  </div>
                )}
                {e.advice && <AdviceSteps id={e.id} advice={e.advice} onGo={close} onDone={show} />}
                {e.advice && e.clarify && !e.clarify.answered && <p className="px-1 text-[14.5px] text-ink-2">{e.clarify.question}</p>}
                {r && r.a.items.length > 0 && <div className="space-y-1.5">{r.a.items.map((it) => <ItemChip key={it.type + it.id} it={it} onGo={close} />)}</div>}
                {r && r.a.actions.map((act, i) => (
                  <button key={act.label} disabled={r.done?.[i]} onClick={() => void run(e.id, i)} className="w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent disabled:opacity-50">
                    {r.done?.[i] ? '✓ ' : ''}{act.label}
                  </button>
                ))}
                {e.clarify && !e.clarify.answered && (e.clarify.review?.length ?? 0) >= 2 && <Review e={e} onSee={() => { close(); setTab('suivi') }} />}
                {e.clarify && !e.clarify.answered && !(e.clarify.review && e.clarify.review.length >= 2) && e.clarify.options.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {e.clarify.options.map((o, i) => (
                      <button key={o} onClick={() => void answerClarify(e, o, () => { close(); setTab('suivi') })} className={`min-h-[36px] rounded-full px-3 py-1.5 text-[14px] font-semibold ${i === 0 && !e.advice ? 'bg-accent text-accent-ink' : 'bg-accent/15 text-accent'}`}>{o}</button>
                    ))}
                  </div>
                )}
                {e.clarify?.answered && <p className="px-1 text-[12.5px] text-ink-3">Réponse : {e.clarify.answered}</p>}
                {e.kind === 'command' && !undone && e.parts && e.parts.length > 1 && canUndoLater(e) && (
                  <ul className="space-y-1 px-1">
                    {e.parts.map((p, i) => (e.snapshots?.some((s) => s.part === i) ? (
                      <li key={i} className="flex items-center gap-2 text-[13px]">
                        <span className={`flex-1 [overflow-wrap:anywhere] ${e.partsUndone?.includes(i) ? 'text-ink-3 line-through' : 'text-ink-2'}`}>{p}</span>
                        {!e.partsUndone?.includes(i) && <button className="shrink-0 px-1 py-1 font-semibold text-accent" onClick={() => void undoJournalPart(e.id, i).then((r) => toast.show(r.message))}>Annuler</button>}
                      </li>
                    ) : null))}
                  </ul>
                )}
                {e.ok && !undone && !e.parts && e.touched?.type === 'task' && openTasks.has(e.touched.id) && lastTouch.get(e.touched.id) === e.id && (
                  <div className="flex gap-1.5">
                    {(Object.keys(QUICK) as Array<keyof typeof QUICK>).map((k) => (
                      <button key={k} onClick={() => void quickTaskReply(e.touched!.id, e.touched!.title ?? 'la tâche', k).then((r) => { if (!r.ok) toast.show(r.message) })} className="rounded-full bg-bg-3 px-3.5 py-1.5 text-[13.5px] font-semibold text-ink-2">{QUICK[k]}</button>
                    ))}
                  </div>
                )}
                {e.id === lastEvent && toIos > 0 && (
                  <button onClick={() => void sendToIos()} className="flex min-h-[40px] w-full items-center gap-2 rounded-xl bg-accent/15 px-3 text-left text-[14px] font-semibold text-accent">
                    <span aria-hidden>📅</span>
                    <span className="flex-1">Envoyer au Calendrier de l’iPhone maintenant ({toIos})</span>
                    <span className="text-[12px] font-normal text-ink-3">Scriptable</span>
                  </button>
                )}
                {e.kind === 'command' && !undone && (
                  <div className="flex flex-wrap items-center gap-2 px-0.5 text-[13px] font-semibold">
                    {canUndoLater(e) && <button className="flex min-h-[32px] items-center gap-1 rounded-full bg-bg-3 px-3 text-accent" onClick={() => void undo(e)}><span aria-hidden>↶</span>{e.parts && e.parts.length > 1 ? 'Tout annuler' : 'Annuler'}</button>}
                    {e.ok && !['check', 'hygiene', 'calendar', 'replan', 'digest', 'briefing'].includes(e.source ?? '') && <button className="min-h-[32px] px-2 text-accent" onClick={() => void notThat(e)}>Pas ça</button>}
                    {e.touched && e.ok && <button className="min-h-[32px] px-2 text-ink-3" onClick={() => openTouched(e)}>Ouvrir</button>}
                    {e === last && (e.ok ? Boolean(e.kinds?.length) : Boolean(e.pending?.length)) && <button className="min-h-[32px] px-2 text-ink-3" onClick={() => void keepExample(e)}>Garder comme exemple</button>}
                    {!e.ok && !e.clarify && <button className="min-h-[32px] px-2 text-accent" onClick={() => { prefill = { text: e.said, focus: e.focus as Mention[] | undefined, n: (prefill?.n ?? 0) + 1 }; emit() }}>Reformuler</button>}
                  </div>
                )}
                {e.kind === 'question' && !e.ok && e === last && (
                  <button onClick={() => retry(e)} className="flex min-h-[32px] items-center gap-1 rounded-full bg-bg-3 px-3 text-[13px] font-semibold text-accent">↻ Réessayer</button>
                )}
                {e.kind === 'question' && e.ok && r && !r.a.ai && (r.a.failed || r.a.intent !== 'none') && e === last && (
                  <button onClick={() => void askJarvis(e.said, { preferAi: true, focus: e.focus as Mention[] | undefined })} className={r.a.failed ? 'min-h-[36px] rounded-full bg-accent/15 px-3.5 py-1.5 text-[14px] font-semibold text-accent' : 'px-1 text-[12.5px] text-ink-3'}>{r.a.failed ? 'Réessayer' : 'Demander à l’IA plutôt ›'}</button>
                )}
              </div>
            </div>
          )
        })}
        {snap.pending.map((p) => (
          <div key={p.id} className="space-y-1.5">
            <UserBubble said={p.q} focus={p.focus} attached={p.attached} onOpen={openAttached} />
            {p.partial ? <div className="mr-4 whitespace-pre-line rounded-2xl rounded-bl-md bg-bg-2 px-3.5 py-2.5 text-[15px] leading-snug [overflow-wrap:anywhere]" aria-live="off">{p.partial}<span className="ml-0.5 animate-pulse text-ink-3" aria-hidden>▍</span></div> : <Typing label={p.attached ? (p.attached.kind === 'pdf' ? 'Je lis le PDF…' : p.attached.kind === 'image' ? 'J’exploite la capture…' : 'Je lis la page…') : p.work ? 'Compris, je m’en occupe…' : 'Je regarde…'} />}
          </div>
        ))}
      </div>
    </JarvisPanel>
  )
}

/**
 * Conversation de Jarvis en plein écran figé (V0.24) : l'en-tête (avec Fermer) et le champ restent en place,
 * seul l'historique défile. La hauteur suit la partie visible de l'écran (clavier ouvert compris), et la page
 * dessous ne bouge plus.
 * V0.25 : le fil reste collé en bas quand on y est (nouveau message, champ qui grandit, clavier qui s'ouvre),
 * mais ne saute plus quand on relit plus haut : un bouton « ↓ » ramène au dernier message.
 */
function JarvisPanel({ open: isOpen, onClose, onActivity, footer, children, follow, mine, top }: { /** L'échange à montrer depuis son début. */ top?: string; open: boolean; onClose: () => void; onActivity?: () => void; footer: ReactNode; children: ReactNode; follow: string; mine: number }) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const [behind, setBehind] = useState(false)
  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    atBottom.current = true
    setBehind(false)
  }, [])
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    // Fige la page dessous (iOS fait défiler le fond sinon) et la rend à sa place à la fermeture
    const y = window.scrollY
    const b = document.body.style
    const prev = { position: b.position, top: b.top, width: b.width, overflow: b.overflow }
    Object.assign(b, { position: 'fixed', top: `-${y}px`, width: '100%', overflow: 'hidden' })
    return () => { window.removeEventListener('keydown', onKey); Object.assign(b, prev); window.scrollTo(0, y) }
  }, [isOpen, onClose])
  // À l'ouverture : directement au dernier message
  useLayoutEffect(() => { if (isOpen) toBottom() }, [isOpen, toBottom])
  // Nouveau contenu : on suit si on était en bas, ou si c'est notre propre message qui part
  const mineRef = useRef(mine)
  useLayoutEffect(() => {
    if (!isOpen) return
    const sent = mine > mineRef.current
    mineRef.current = mine
    if (atBottom.current || sent) toBottom()
    else setBehind(true)
  }, [follow, mine, isOpen, toBottom])
  // V1.02 : un conseil tient sur plus d'un écran : on arrive à son début, pas sur ses boutons
  const seenTop = useRef(top)
  useEffect(() => {
    if (seenTop.current === top) return
    seenTop.current = top
    const el = scroller.current
    const at = isOpen && top && el ? el.querySelector(`[data-entry="${CSS.escape(top)}"]`) : null
    if (!el || !at) return
    atBottom.current = false
    el.scrollTo({ top: el.scrollTop + at.getBoundingClientRect().top - el.getBoundingClientRect().top - 12 })
  }, [top, isOpen])
  // Le fil ou la zone visible change de taille (clavier, champ qui grandit, image) : on reste collé en bas
  useEffect(() => {
    if (!isOpen || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (atBottom.current) toBottom() })
    if (scroller.current) ro.observe(scroller.current)
    if (content.current) ro.observe(content.current)
    return () => ro.disconnect()
  }, [isOpen, toBottom])
  if (!isOpen) return null
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
    if (atBottom.current) setBehind(false)
  }
  return (
    <div className="fixed inset-x-0 z-40 flex flex-col overflow-hidden" style={{ top: 'var(--vvtop, 0px)', height: 'var(--vvh, 100dvh)', background: 'var(--c-bg-0)', overscrollBehavior: 'contain' }} role="dialog" aria-modal="true" aria-label="Jarvis">
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 pb-2" style={{ paddingTop: 'calc(var(--sat, 0px) + 8px)' }}>
        <span className="text-[17px] font-semibold">Jarvis</span>
        <div className="flex items-center gap-1">
        {onActivity && <button onClick={onActivity} className="h-10 px-3 text-[15px] font-semibold text-accent active:opacity-70">Activité</button>}
        <button onClick={onClose} className="h-10 rounded-full bg-bg-3 px-5 text-[15px] font-semibold text-accent active:opacity-70">Fermer</button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto px-4 pt-3" style={{ overscrollBehavior: 'contain', WebkitOverflowScrolling: 'touch' }} aria-live="polite">
          <div ref={content}>{children}</div>
        </div>
        {behind && (
          <button onClick={() => toBottom(true)} className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-accent px-4 py-2 text-[13.5px] font-semibold text-accent-ink shadow-lg" aria-label="Aller au dernier message">↓ Nouveau message</button>
        )}
      </div>
      <div className="shrink-0 border-t border-line px-4 pt-2" style={{ paddingBottom: 'calc(var(--sab-kb, var(--sab)) + 6px)' }}>{footer}</div>
    </div>
  )
}
