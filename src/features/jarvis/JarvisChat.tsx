import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNav, type Screen } from '../../app/nav'
import { Sheet } from '../../ui/Sheet'
import { answerQuestion, type Answer, type AnswerItem, type Mention, type Turn } from '../../domain/jarvis/answer'
import { TYPE_LABEL } from '../../domain/rules/graph'
import { MentionChip, useJarvisSubmit, useJarvisToast } from './JarvisBar'

/** Fil de discussion avec Jarvis : gardé tant que l'app est ouverte (questions de suite : « et demain ? »). */
interface Entry { id: number; q: string; a?: Answer; done?: Record<number, boolean>; focus?: Mention[] }
let entries: Entry[] = []
let open = false
const subs = new Set<() => void>()
const emit = () => { snapshot = { entries, open }; subs.forEach((f) => f()) }
let snapshot = { entries, open }
const store = { subscribe: (f: () => void) => { subs.add(f); return () => subs.delete(f) }, get: () => snapshot }

function history(): Turn[] {
  return entries.filter((e) => e.a).slice(-3).flatMap((e) => [{ role: 'user' as const, content: e.q }, { role: 'assistant' as const, content: e.a!.text }])
}

/** Pose une question à Jarvis et ouvre la discussion. */
export async function askJarvis(q: string, opts: { preferAi?: boolean; focus?: Mention[] } = {}): Promise<void> {
  const h = history()
  const e: Entry = { id: Date.now(), q, ...(opts.focus?.length ? { focus: opts.focus } : {}) }
  entries = [...entries.slice(-19), e]
  open = true
  emit()
  let a: Answer
  try { a = await answerQuestion(q, { history: h, preferAi: opts.preferAi, focus: opts.focus }) } catch (err) {
    a = { intent: 'none', text: `Oups : ${err instanceof Error ? err.message : 'erreur'}`, items: [], actions: [] }
  }
  entries = entries.map((x) => (x.id === e.id ? { ...x, a } : x))
  emit()
}

export function screenOf(it: Pick<AnswerItem, 'type' | 'id'>): Screen | 'suivi' {
  switch (it.type) {
    case 'task': return { kind: 'task', id: it.id }
    case 'note': return { kind: 'note', id: it.id }
    case 'project': return { kind: 'project', id: it.id }
    case 'list': return { kind: 'list', id: it.id }
    default: return 'suivi'
  }
}

const ICON: Record<AnswerItem['type'], string> = { task: '☐', note: '✎', resolution: '◎', project: '◆', list: '≡' }

export function ItemChip({ it, onGo }: { it: AnswerItem; onGo: () => void }) {
  const { push, setTab } = useNav()
  return (
    <button onClick={() => { onGo(); const s = screenOf(it); if (s === 'suivi') setTab('suivi'); else push(s) }} className="flex w-full items-center gap-2 rounded-xl border border-line bg-bg-2 px-3 py-2 text-left active:opacity-70">
      <span className="w-4 shrink-0 text-center text-ink-3" aria-hidden>{ICON[it.type]}</span>
      <span className="min-w-0 flex-1 truncate text-[14.5px]">{it.label}</span>
      <span className="shrink-0 text-[12px] text-ink-3">{it.detail ?? TYPE_LABEL[it.type]}</span>
    </button>
  )
}

export function JarvisChat() {
  const { entries: list, open: isOpen } = useSyncExternalStore(store.subscribe, store.get)
  const show = useJarvisToast()
  const submitTo = useJarvisSubmit()
  const [text, setText] = useState('')
  // La suite de la discussion parle des mêmes objets (« supprime-la », « et pour lundi ? »)
  const lastFocus = list[list.length - 1]?.focus ?? []
  const [dropped, setDropped] = useState<string[]>([])
  const focus = lastFocus.filter((m) => !dropped.includes(m.id))
  const end = useRef<HTMLDivElement>(null)
  const close = () => { open = false; emit() }
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [list, isOpen])

  const run = async (e: Entry, i: number) => {
    const act = e.a!.actions[i]
    const r = await act.run()
    entries = entries.map((x) => (x.id === e.id ? { ...x, done: { ...x.done, [i]: r.ok } } : x))
    emit()
    show(r)
  }

  return (
    <Sheet open={isOpen} onClose={close} title="Jarvis">
      <div className="space-y-4 pb-2">
        {list.map((e) => (
          <div key={e.id} className="space-y-2">
            <div className="ml-10 rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-[15px] text-accent-ink">{e.q}</div>
            {!e.a ? (
              <div className="mr-10 animate-pulse rounded-2xl rounded-bl-md bg-bg-2 px-3.5 py-2 text-[15px] text-ink-3">Je regarde…</div>
            ) : (
              <div className="mr-4 space-y-2">
                <div className="whitespace-pre-line rounded-2xl rounded-bl-md bg-bg-2 px-3.5 py-2.5 text-[15px] leading-snug">
                  {e.a.text}
                  {e.a.ai && <span className="ml-1.5 align-middle text-[11px] text-ink-3">· IA</span>}
                </div>
                {e.a.items.length > 0 && <div className="space-y-1.5">{e.a.items.map((it) => <ItemChip key={it.type + it.id} it={it} onGo={close} />)}</div>}
                {e.a.actions.map((act, i) => (
                  <button key={act.label} disabled={e.done?.[i]} onClick={() => void run(e, i)} className="w-full rounded-xl bg-accent/15 px-3 py-2.5 text-left text-[14.5px] font-semibold text-accent disabled:opacity-50">
                    {e.done?.[i] ? '✓ ' : ''}{act.label}
                  </button>
                ))}
                {!e.a.ai && e.a.intent !== 'none' && e === list[list.length - 1] && (
                  <button onClick={() => void askJarvis(e.q, { preferAi: true })} className="px-1 text-[12.5px] text-ink-3">Demander à l’IA plutôt ›</button>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      {focus.length > 0 && <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[12.5px] text-ink-3">À propos de {focus.map((m) => <MentionChip key={m.id} m={m} onRemove={() => setDropped((d) => [...d, m.id])} />)}</div>}
      <form className="sticky bottom-0 flex gap-2 bg-bg-0 py-2" onSubmit={(ev) => {
        ev.preventDefault()
        const t = text.trim()
        if (!t) return
        setText('')
        // Une consigne (« supprime-la », « reporte à lundi ») s'exécute ; une question continue la discussion
        if (focus.length) void submitTo(t, focus).then((ok) => { if (!ok) setText(t) })
        else void askJarvis(t)
      }}>
        <input className="field" placeholder={focus.length ? "Une question, ou « supprime », « reporte »…" : "Une autre question…"} value={text} onChange={(ev) => setText(ev.target.value)} enterKeyHint="send" aria-label="Question à Jarvis" />
        {list.length > 0 && <button type="button" className="shrink-0 px-2 text-[13px] text-ink-3" onClick={() => { entries = []; emit() }}>Effacer</button>}
      </form>
    </Sheet>
  )
}
