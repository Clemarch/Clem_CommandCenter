/** Un rendez-vous touché dans l'agenda (V0.22) : ce qui s'y rattache (notes, décisions, points ouverts). */
import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { Sheet } from '../../ui/Sheet'
import { useNav } from '../../app/nav'
import { briefingFor } from '../../domain/jarvis/run'
import type { Briefing } from '../../domain/jarvis/briefing'
import { openJarvis } from '../jarvis/JarvisChat'
import { db } from '../../db/schema'
import { saveNote, setNoteMeta } from '../../domain/actions'
import { findMeetingNote, meetingNoteDraft } from '../../domain/notes/meeting'
import type { CalEvent } from '../../domain/rules/dashboard'

export function EventBriefSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { push } = useNav()
  const [b, setB] = useState<Briefing | null>(null)
  useEffect(() => { setB(null); if (id) void briefingFor(id).then(setB).catch(() => {}) }, [id])
  const go = (fn: () => void) => { onClose(); fn() }
  const ev = b?.event
  // V0.36 : la note du rendez-vous (créée une fois, rouverte ensuite), rangée dans son projet si on le devine
  const meetingNote = async (e: CalEvent) => {
    const notes = await db.notes.toArray()
    const found = findMeetingNote(e, notes)
    if (found) return go(() => push({ kind: 'note', id: found.id }))
    const [projects, tasks] = await Promise.all([db.projects.toArray(), db.tasks.filter((t) => !t.deletedAt && !!t.projectId).toArray()])
    const d = meetingNoteDraft(e, { projects, tasks, notes })
    const n = await saveNote({ title: d.title, body: d.body, projectId: d.projectId })
    if (!n.tags.includes('réunion')) await setNoteMeta(n.id, { tags: [...n.tags, 'réunion'] })
    go(() => push({ kind: 'note', id: n.id }))
  }
  return (
    <Sheet open={!!id} onClose={onClose} title={ev?.title ?? 'Rendez-vous'}>
      {ev && (
        <div className="space-y-3 pb-2">
          <p className="text-[14px] text-ink-2">{ev.allDay ? format(new Date(ev.start), 'EEEE d MMMM', { locale: fr }) : `${format(new Date(ev.start), "EEEE d MMMM, HH'h'mm", { locale: fr })} – ${format(new Date(ev.end), "HH'h'mm")}`}{ev.location ? ` · ${ev.location}` : ''}{ev.calendar ? ` · ${ev.calendar}` : ''}</p>
          {b.decisions.length > 0 && (
            <div className="card p-3">
              <div className="kicker pb-1">Déjà décidé</div>
              {b.decisions.map((d, i) => <button key={i} className="block w-full py-0.5 text-left text-[14px]" onClick={() => go(() => push({ kind: 'note', id: d.noteId }))}>✓ {d.text}</button>)}
            </div>
          )}
          {(b.notes.length > 0 || b.openTasks.length > 0) ? (
            <div className="flex flex-wrap gap-1.5">
              {b.notes.map((n) => <button key={n.id} onClick={() => go(() => push({ kind: 'note', id: n.id }))} className="max-w-full rounded-2xl text-left wrap-anywhere bg-bg-3 px-2.5 py-1 text-[13px]">📝 {n.label}</button>)}
              {b.openTasks.map((t) => <button key={t.id} onClick={() => go(() => push({ kind: 'task', id: t.id }))} className="max-w-full rounded-2xl text-left wrap-anywhere bg-accent/10 px-2.5 py-1 text-[13px] text-accent">☐ {t.label}</button>)}
              {b.projects.map((p) => <button key={p.id} onClick={() => go(() => push({ kind: 'project', id: p.id }))} className="max-w-full rounded-2xl text-left wrap-anywhere bg-bg-3 px-2.5 py-1 text-[13px]">◆ {p.label}</button>)}
            </div>
          ) : <p className="text-[13.5px] text-ink-3">Rien de lié dans tes notes ou tâches.</p>}
          <button className="w-full rounded-xl bg-bg-3 py-2.5 text-[14.5px] font-semibold" onClick={() => void meetingNote(ev)}>📝 Note de ce rendez-vous</button>
          <button className="w-full rounded-xl bg-accent/10 py-2.5 text-[14.5px] font-semibold text-accent" onClick={() => go(() => openJarvis({ prefill: `« ${ev.title} » ` }))}>Dire à Jarvis (déplacer, retirer, préparer…)</button>
        </div>
      )}
    </Sheet>
  )
}
