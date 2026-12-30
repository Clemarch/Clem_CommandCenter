import { useState, useSyncExternalStore } from 'react'
import { format, isToday, isYesterday } from 'date-fns'
import { fr } from 'date-fns/locale'
import { useNow } from '../../app/lifecycle'
import { useNav, type Screen } from '../../app/nav'
import type { InboxItem } from '../../db/types'
import type { CalDraft } from '../../domain/calendar'
import { isAlone } from '../../domain/jarvis/activity'
import { canUndoLater, patchJournal, undoJournal, undoJournalPart, type JournalEntry } from '../../domain/jarvis/journal'
import type { JarvisResult } from '../../domain/jarvis/run'
import { busyStore } from '../../lib/busy'
import { firstLine } from '../../lib/markdown'
import { Button, Empty, Header, SectionTitle } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'
import { sendNow } from '../calendar/sendNow'
import { Proposal, ToKnow } from '../inbox/InboxView'
import { notesOf } from '../../domain/jarvis/proposal'
import { HygieneReview } from './HygieneReview'
import { answerClarify, openJarvis, ReplyText, Review, touchedScreen, useAiStatus } from './JarvisChat'
import { useActivity } from './useActivity'
import { ClosedWork } from './ClosedWork'
import { Missions } from './Missions'

const clean = (s: string) => s.replace(/^Jarvis IA · /, '')
const itemName = (i: InboxItem) => firstLine((i.text ?? '').replace(/^Jarvis [^\n]*\n---\n/, '')) || i.url || (i.kind === 'photo' ? 'Photo' : i.kind === 'audio' ? 'Mémo vocal' : 'Capture')
const dayName = (iso: string) => { const d = new Date(iso); return isToday(d) ? 'Aujourd’hui' : isYesterday(d) ? 'Hier' : format(d, 'EEEE d MMMM', { locale: fr }) }
const eventLine = (d: CalDraft) => `${d.title} · ${format(new Date(d.start), d.allDay ? 'EEE d MMM' : "EEE d MMM HH'h'mm", { locale: fr })}`

/** V0.59 : ce qui attend ta décision, ce que Jarvis fait en ce moment, et ce qu'il a fait (avec Annuler). */
export function JarvisView({ missions }: { missions?: boolean } = {}) {
  const { pop, push } = useNav()
  const toast = useToast()
  const now = useNow()
  const activity = useActivity(now)
  const jobs = useSyncExternalStore(busyStore.subscribe, busyStore.get)
  const ai = useAiStatus(jobs.length)
  const [aloneOnly, setAloneOnly] = useState(false)
  const header = <Header title="Jarvis" kicker={activity ? (activity.todo.count ? `${activity.todo.count} à décider` : 'Rien à décider') : ''} onBack={pop} right={<Button variant="ghost" onClick={() => openJarvis()}>Conversation</Button>} />
  if (!activity) return header
  const { todo, doing } = activity
  const done = aloneOnly ? activity.done.filter(isAlone) : activity.done
  const idle = !jobs.length && !doing.inbox.length && !doing.queued.length && !doing.events.length
  const send = (confirmDrafts: boolean) => void sendNow((m) => toast.show(m), { confirmDrafts })

  return (
    <>
      {header}
      <div className="px-4 pb-6">
        {ai && <p className="card px-4 py-3 text-[14px] font-semibold text-[color:var(--c-lv2)]" role="status">{ai}</p>}

        <SectionTitle count={todo.count || undefined}>À toi de décider</SectionTitle>
        {todo.count === 0 && <Empty>Rien ne t’attend.</Empty>}
        <div className="space-y-3">
          {todo.asks.map((e) => <Ask key={e.id} e={e} />)}
          {todo.proposals.map((it) => (
            <article key={it.id} className="card p-4">
              <p className="block wrap-anywhere text-[15px] font-medium [overflow-wrap:anywhere]">{itemName(it)}</p>
              {it.aiPlan && <ToKnow notes={notesOf(it.aiPlan)} />}
              <Proposal item={it} onDone={(r) => toast.show(r.message, { undo: r.undo })} />
              <button className="mt-2 min-h-[36px] text-[13.5px] text-ink-3" onClick={() => push({ kind: 'inbox' })}>Ranger autrement dans l’Inbox ›</button>
            </article>
          ))}
          {todo.hygiene && <HygieneReview />}
          {todo.events.length > 0 && (
            <article className="card p-4">
              <p className="text-[15px] font-medium">{todo.events.length > 1 ? `${todo.events.length} événements à envoyer` : 'Un événement à envoyer'} au Calendrier</p>
              <ul className="mt-1 space-y-0.5 text-[13.5px] text-ink-2">{todo.events.map((d) => <li key={d.id}>{eventLine(d)}{d.error ? ` · refusé : ${d.error}` : ''}</li>)}</ul>
              <Button variant="primary" className="mt-3 w-full" onClick={() => send(true)}>Envoyer au Calendrier</Button>
            </article>
          )}
          {todo.unsorted.length > 0 && (
            <button className="card w-full p-4 text-left active:opacity-70" onClick={() => push({ kind: 'inbox' })}>
              <span className="block text-[15px] font-medium">{todo.unsorted.length > 1 ? `${todo.unsorted.length} captures` : 'Une capture'} à ranger toi-même ›</span>
              <span className="mt-0.5 block wrap-anywhere text-[13.5px] text-ink-3">{todo.unsorted.slice(0, 3).map(itemName).join(' · ')}</span>
            </button>
          )}
        </div>

        <SectionTitle>En cours</SectionTitle>
        {idle ? <Empty>Jarvis ne fait rien en ce moment.</Empty> : (
          <ul className="card divide-y divide-line px-4 text-[14.5px]">
            {jobs.map((j) => <li key={j.id} className="flex items-center gap-2 py-3"><span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />{j.label}</li>)}
            {doing.inbox.length > 0 && <li className="py-3">{doing.inbox.length > 1 ? `${doing.inbox.length} captures` : 'Une capture'} à lire et à ranger<span className="block wrap-anywhere text-[13px] text-ink-3">{doing.inbox.slice(0, 3).map(itemName).join(' · ')}</span></li>}
            {doing.queued.length > 0 && <li className="py-3">En attente du réseau<span className="block text-[13px] text-ink-3 [overflow-wrap:anywhere]">{doing.queued.join(' · ')}</span></li>}
            {doing.events.length > 0 && (
              <li className="flex items-center gap-3 py-3">
                <span className="min-w-0 flex-1">{doing.events.length > 1 ? `${doing.events.length} changements partiront` : 'Un changement partira'} au prochain passage du Calendrier<span className="block wrap-anywhere text-[13px] text-ink-3">{doing.events.map((d) => d.title).join(' · ')}</span></span>
                <button className="min-h-[36px] shrink-0 font-semibold text-accent" onClick={() => send(false)}>Envoyer</button>
              </li>
            )}
          </ul>
        )}

        <Missions focus={missions} />

        <ClosedWork />

        <SectionTitle>Fait</SectionTitle>
        <div className="segmented" role="group" aria-label="Actions affichées">
          <button type="button" aria-pressed={!aloneOnly} onClick={() => setAloneOnly(false)}>Tout</button>
          <button type="button" aria-pressed={aloneOnly} onClick={() => setAloneOnly(true)}>De lui-même</button>
        </div>
        {done.length === 0 && <Empty>{aloneOnly ? 'Jarvis n’a rien fait de lui-même récemment.' : 'Aucune action récente.'}</Empty>}
        {done.map((e, i) => (
          <div key={e.id}>
            {(i === 0 || dayName(done[i - 1].at) !== dayName(e.at)) && <h3 className="mt-4 mb-1 px-1 text-[13px] font-semibold text-ink-3 first-letter:uppercase">{dayName(e.at)}</h3>}
            <Done e={e} onOpen={(s) => push(s)} />
          </div>
        ))}
        {done.length > 0 && <p className="mt-4 px-1 text-[12.5px] text-ink-3">Cette liste suit les 40 derniers échanges avec Jarvis.</p>}
      </div>
    </>
  )
}

/** Une question ou une proposition de la conversation, avec ses réponses à toucher. */
function Ask({ e }: { e: JournalEntry }) {
  const toast = useToast()
  const { setTab } = useNav()
  const clarify = e.clarify!
  const review = (clarify.review?.length ?? 0) >= 2
  const text = clean(e.reply).split('\n').filter((l) => !review || !l.startsWith('• ')).join('\n')
  const refusable = review || clarify.options.some((o) => /^(?:non|laisser|aucune?|rien)/i.test(o))
  const goSuivi = () => setTab('suivi')
  const tell = (r?: JarvisResult) => { if (r) toast.show(clean(r.message), r.undo ? { undo: r.undo } : undefined) }
  return (
    <article className="card p-4">
      <p className="text-[12.5px] text-ink-3">{dayName(e.at)} · {isAlone(e) ? e.said : `« ${firstLine(e.said).slice(0, 80)} »`}</p>
      <p className="mt-1 whitespace-pre-line text-[15px] leading-snug [overflow-wrap:anywhere]"><ReplyText e={e} text={text} /></p>
      {!text.includes(clarify.question) && !review && <p className="mt-1 text-[15px] font-medium">{clarify.question}</p>}
      {review ? <div className="mt-2"><Review e={e} onSee={goSuivi} onResult={tell} /></div> : (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {clarify.options.map((o, i) => (
            <button key={o} onClick={() => void answerClarify(e, o, goSuivi).then(tell)} className={`min-h-[40px] rounded-full px-4 py-1.5 text-[14.5px] font-semibold ${i === 0 ? 'bg-accent text-accent-ink' : 'bg-accent/15 text-accent'}`}>{o}</button>
          ))}
          {!refusable && <button onClick={() => void patchJournal(e.id, { clarify: { ...clarify, answered: 'Ignorée' } })} className="min-h-[40px] rounded-full px-3 text-[14.5px] text-ink-3">Ignorer</button>}
        </div>
      )}
    </article>
  )
}

/** Une action faite : ce qui a changé, à la demande de qui, et de quoi l'annuler. */
function Done({ e, onOpen }: { e: JournalEntry; onOpen: (s: Screen) => void }) {
  const toast = useToast()
  const undoable = canUndoLater(e)
  const parts = undoable && e.parts && e.parts.length > 1 && e.snapshots?.some((s) => s.part !== undefined) ? e.parts : null
  return (
    <article className="border-b border-line px-1 py-3">
      <p className={`whitespace-pre-line text-[15px] leading-snug [overflow-wrap:anywhere] ${e.undoneAt ? 'text-ink-3 line-through' : ''}`}>{parts ? `${parts.length} actions` : clean(e.reply)}</p>
      {parts && (
        <ul className="mt-1 space-y-0.5">
          {parts.map((p, i) => (
            <li key={i} className="flex items-center gap-2 text-[13.5px]">
              <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${e.partsUndone?.includes(i) ? 'text-ink-3 line-through' : 'text-ink-2'}`}>{p}</span>
              {!e.partsUndone?.includes(i) && e.snapshots?.some((s) => s.part === i) && <button className="min-h-[32px] shrink-0 px-1 font-semibold text-accent" onClick={() => void undoJournalPart(e.id, i).then((r) => toast.show(r.message))}>Annuler</button>}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center gap-3 text-[13px]">
        <span className="min-w-0 flex-1 wrap-anywhere text-ink-3">{format(new Date(e.at), "HH'h'mm")} · {isAlone(e) ? 'de lui-même' : `« ${firstLine(e.said)} »`}{e.undoneAt ? ' · annulé' : ''}</span>
        {e.touched && !e.undoneAt && <button className="min-h-[32px] shrink-0 text-ink-2" onClick={() => void touchedScreen(e.touched!).then((s) => { if (s) onOpen(s) })}>Ouvrir</button>}
        {undoable && <button className="min-h-[32px] shrink-0 font-semibold text-accent" onClick={() => void undoJournal(e.id).then((r) => toast.show(r.message))}>{parts ? 'Tout annuler' : 'Annuler'}</button>}
      </div>
    </article>
  )
}
