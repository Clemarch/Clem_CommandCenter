import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useToast } from '../../ui/Toast'
import { confirmEvent, getCalendars, removeEvent, visibleDrafts, whenLabel, type CalDraft, type CalInfo } from '../../domain/calendar'
import { EventSheet, STATUS_LABEL } from './EventSheet'
import { sendNow } from './sendNow'

/**
 * Accueil : les événements capturés qui vont vers le Calendrier de l'iPhone.
 * Un toucher ouvre l'événement (heure, lieu, calendrier) ; « Ajouter maintenant » lance le script.
 */
export function CalendarOutCard({ now }: { now: Date }) {
  const toast = useToast()
  const drafts = useLiveQuery(async () => ((await db.meta.get('calOut'))?.value as CalDraft[] | undefined) ?? [], [], [] as CalDraft[])
  const cals = useLiveQuery(getCalendars, [], [] as CalInfo[])
  const pushError = useLiveQuery(async () => ((await db.meta.get('calPushError'))?.value as string | undefined) ?? '', [], '')
  const [open, setOpen] = useState<string | null>(null)
  const list = visibleDrafts(drafts, now)
  const waiting = list.filter((d) => d.status === 'pending').length
  const colorOf = (d: CalDraft) => cals.find((c) => c.id === d.calendarId)?.color ?? 'var(--c-ink-3)'

  if (!list.length) return null
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-baseline justify-between px-1">
        <span className="kicker !text-[12px] tracking-wider">VERS LE CALENDRIER</span>
        <button aria-label="Nouvel événement" className="text-[13.5px] font-semibold text-accent" onClick={() => setOpen('new')}>＋</button>
      </div>
      <div className="card divide-y divide-[var(--c-line)] overflow-hidden">
          {list.map((d) => (
            <div key={d.id} className="flex items-center gap-3 px-4 py-3">
              <span className="h-9 w-1 shrink-0 rounded-full" style={{ background: colorOf(d) }} />
              <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(d.id)}>
                <div className="wrap-anywhere text-[15px] font-semibold">{d.title}</div>
                <div className="wrap-anywhere text-[13px] text-ink-3">
                  {whenLabel(d)}{d.calendarTitle ? ` · ${d.calendarTitle}` : ''}{d.location ? ` · ${d.location}` : ''}
                </div>
                <div className={`text-[12.5px] ${d.status === 'error' ? 'text-imp' : d.status === 'added' ? 'text-ok' : 'text-ink-3'}`}>
                  {STATUS_LABEL[d.status]}{d.error ? ` : ${d.error}` : ''}{d.taskIds?.length ? ` · ${d.taskIds.length} tâche${d.taskIds.length > 1 ? 's' : ''} liée${d.taskIds.length > 1 ? 's' : ''}` : ''}
                </div>
              </button>
              {d.status === 'draft' && (
                <div className="flex shrink-0 gap-1">
                  <button className="tap rounded-full px-2 text-[13.5px] text-ink-3" onClick={async () => { await removeEvent(d.id); toast.show('Événement écarté') }}>Non</button>
                  <button className="tap rounded-full bg-accent/15 px-3 text-[13.5px] font-semibold text-accent" onClick={async () => { await confirmEvent(d.id); toast.show(`Ajouté${d.calendarTitle ? ` à ${d.calendarTitle}` : ''}`, { action: { label: 'Maintenant', run: () => void sendNow((m) => toast.show(m)) } }) }}>Ajouter</button>
                </div>
              )}
            </div>
          ))}
          {pushError && <p className="px-4 py-2.5 text-[13px] text-imp">{pushError}</p>}
          {waiting > 0 && (
            <button className="tap w-full px-4 py-2.5 text-left text-[14px] font-semibold text-accent" onClick={() => void sendNow((m) => toast.show(m))}>
              Ajouter maintenant ({waiting}) ›
              <span className="block text-[12px] font-normal text-ink-3">Ouvre Scriptable une seconde. Sinon, ça se fait au prochain passage de Cockpit Sync.</span>
            </button>
          )}
      </div>
      <EventSheet id={open && open !== 'new' ? open : undefined} open={open !== null} onClose={() => setOpen(null)} />
    </section>
  )
}
