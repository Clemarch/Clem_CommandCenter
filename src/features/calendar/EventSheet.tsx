import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format } from 'date-fns'
import { db } from '../../db/schema'
import { Sheet } from '../../ui/Sheet'
import { Button } from '../../ui/primitives'
import { sendNow } from './sendNow'
import { useToast } from '../../ui/Toast'
import {
  addEvent, confirmEvent, defaultEnd, getCalendars, getCalSettings, pickCalendar, removeEvent, retryEvent, updateEvent, whenLabel,
  type CalDraft, type CalInfo,
} from '../../domain/calendar'

const local = (iso: string, allDay?: boolean) => format(new Date(iso), allDay ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm")
const fromLocal = (v: string, allDay?: boolean) => new Date(allDay ? `${v}T00:00` : v).toISOString()

export const STATUS_LABEL: Record<CalDraft['status'], string> = {
  draft: 'À confirmer',
  pending: 'En route vers le Calendrier',
  added: 'Dans le Calendrier ✓',
  remove: 'Retrait en cours',
  removed: 'Retiré',
  error: 'Pas ajouté',
}

/** Pastilles de calendrier : un toucher suffit pour choisir où l'événement va. */
export function CalendarChips({ cals, value, onChange }: { cals: CalInfo[]; value?: string; onChange: (id: string) => void }) {
  if (!cals.length) return <p className="text-[13px] text-ink-3">Tes calendriers apparaîtront ici après le prochain passage du script « Cockpit Sync » (V0.13). En attendant, l’événement va dans le calendrier par défaut de l’iPhone.</p>
  return (
    <div className="flex flex-wrap gap-2">
      {cals.map((c) => (
        <button key={c.id} type="button" aria-pressed={c.id === value} onClick={() => onChange(c.id)}
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[14px] ${c.id === value ? 'bg-accent text-white font-semibold' : 'bg-bg-2 text-ink-1'}`}>
          <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: c.color ?? 'var(--c-ink-3)' }} />
          {c.title}
        </button>
      ))}
    </div>
  )
}

/**
 * Feuille d'un événement : tout se règle ici (titre, jour, heure, lieu, calendrier).
 * id absent : nouvel événement.
 */
export function EventSheet({ id, open, onClose }: { id?: string; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const draft = useLiveQuery(async () => (id ? ((await db.meta.get('calOut'))?.value as CalDraft[] | undefined)?.find((d) => d.id === id) : undefined), [id])
  const cals = useLiveQuery(getCalendars, [], [] as CalInfo[])
  const [title, setTitle] = useState('')
  const [allDay, setAllDay] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [location, setLocation] = useState('')
  const [notes, setNotes] = useState('')
  const [calId, setCalId] = useState<string | undefined>()
  const [loadedFor, setLoadedFor] = useState<string | null>(null)

  // Remplit le formulaire une fois par ouverture
  useEffect(() => {
    if (!open) { setLoadedFor(null); return }
    const key = id ?? 'new'
    if (loadedFor === key) return
    if (id && !draft) return
    if (draft) {
      setTitle(draft.title); setAllDay(!!draft.allDay); setStart(local(draft.start, draft.allDay)); setEnd(local(draft.end, draft.allDay))
      setLocation(draft.location ?? ''); setNotes(draft.notes ?? ''); setCalId(draft.calendarId)
    } else {
      const s = new Date(); s.setMinutes(0, 0, 0); s.setHours(s.getHours() + 1)
      setTitle(''); setAllDay(false); setStart(local(s.toISOString())); setEnd(local(defaultEnd(s.toISOString()))); setLocation(''); setNotes('')
      void Promise.all([getCalendars(), getCalSettings()]).then(([c, st]) => setCalId(pickCalendar(undefined, c, st)?.id))
    }
    setLoadedFor(key)
  }, [open, id, draft, loadedFor])

  const changeStart = (v: string) => {
    if (!v) return
    // La fin suit le début (même durée)
    if (start && end) {
      const delta = new Date(fromLocal(v, allDay)).getTime() - new Date(fromLocal(start, allDay)).getTime()
      setEnd(local(new Date(new Date(fromLocal(end, allDay)).getTime() + delta).toISOString(), allDay))
    }
    setStart(v)
  }
  const toggleAllDay = (v: boolean) => {
    const s = fromLocal(start, allDay)
    const e = fromLocal(end || start, allDay)
    setAllDay(v); setStart(local(s, v)); setEnd(local(v ? e : defaultEnd(s), v))
  }

  const save = async (andConfirm = false) => {
    if (!title.trim() || !start) return toast.show('Il faut un titre et une date')
    const fields = { title: title.trim(), start: fromLocal(start, allDay), end: end ? fromLocal(end, allDay) : undefined, allDay, location: location.trim() || undefined, notes: notes.trim() || undefined }
    if (draft) {
      await updateEvent(draft.id, { ...fields, end: fields.end ?? defaultEnd(fields.start, allDay), ...(calId ? { calendarId: calId } : {}) })
      if (andConfirm) await confirmEvent(draft.id)
      toast.show(draft.status === 'added' ? 'Modifié · le Calendrier suivra au prochain passage du script' : 'Enregistré', { action: { label: 'Ajouter maintenant', run: () => void sendNow((m) => toast.show(m)) } })
    } else {
      const r = await addEvent({ ...fields, calendarId: calId, confirm: false })
      toast.show(`Ajouté${r.draft.calendarTitle ? ` à ${r.draft.calendarTitle}` : ''} : ${r.draft.title} · ${whenLabel(r.draft)}${r.tasks.length ? ` · + ${r.tasks.length} tâche${r.tasks.length > 1 ? 's' : ''}` : ''}`, { undo: r.undo })
    }
    onClose()
  }

  const remove = async () => {
    if (!draft) return onClose()
    await removeEvent(draft.id)
    toast.show(draft.status === 'added' ? 'Retiré · il disparaîtra du Calendrier au prochain passage du script' : 'Événement retiré')
    onClose()
  }

  return (
    <Sheet open={open} onClose={onClose} title={draft ? 'Événement' : 'Nouvel événement'}>
      <div className="space-y-3 pb-2">
        {draft && (
          <p className={`text-[13.5px] ${draft.status === 'error' ? 'text-imp' : draft.status === 'added' ? 'text-ok' : 'text-ink-3'}`}>
            {STATUS_LABEL[draft.status]}{draft.error ? ` : ${draft.error}` : ''}
          </p>
        )}
        <input className="field text-[16px] font-semibold" placeholder="Titre (ex. Dîner chez Paul)" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Toute la journée</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={allDay} onChange={(e) => toggleAllDay(e.target.checked)} />
        </label>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
          <span className="text-[14px] text-ink-2">Début</span>
          <input className="field" type={allDay ? 'date' : 'datetime-local'} value={start} onChange={(e) => changeStart(e.target.value)} />
          <span className="text-[14px] text-ink-2">Fin</span>
          <input className="field" type={allDay ? 'date' : 'datetime-local'} value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <input className="field" placeholder="Lieu (facultatif)" value={location} onChange={(e) => setLocation(e.target.value)} />
        <textarea className="field text-[14px]" rows={2} placeholder="Notes : référence, siège, ce qu’il faut apporter…" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div>
          <p className="mb-1.5 text-[13px] font-semibold text-ink-2">Calendrier</p>
          <CalendarChips cals={cals} value={calId} onChange={setCalId} />
        </div>
        {draft?.status === 'error'
          ? <Button variant="primary" className="w-full" onClick={async () => { await save(); await retryEvent(draft.id) }}>Réessayer</Button>
          : draft?.status === 'draft'
            ? <Button variant="primary" className="w-full" onClick={() => save(true)}>Ajouter au Calendrier</Button>
            : <Button variant="primary" className="w-full" onClick={() => save()}>{draft ? 'Enregistrer' : 'Ajouter au Calendrier'}</Button>}
        {draft && <Button variant="ghost" className="w-full !text-imp" onClick={remove}>{draft.status === 'added' ? 'Retirer du Calendrier' : 'Supprimer'}</Button>}
      </div>
    </Sheet>
  )
}
