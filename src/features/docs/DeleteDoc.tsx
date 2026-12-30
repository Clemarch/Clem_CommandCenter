/** Supprimer un document (V0.84) : ce qui en vient est listé, coché d'avance ; décoche ce que tu gardes. */
import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { fr } from 'date-fns/locale'
import { leftovers, removeDoc, removedLine, type Leftovers } from '../../domain/docDelete'
import type { DocEntry } from '../../domain/docs'
import type { Undo } from '../../domain/actions/undo'
import { Button } from '../../ui/primitives'
import { Sheet } from '../../ui/Sheet'

export function DeleteDoc({ doc, onClose, onDone }: { doc: DocEntry; onClose: () => void; onDone: (said: string, undo: Undo) => void }) {
  const [left, setLeft] = useState<Leftovers | null>(null)
  const [keep, setKeep] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let on = true
    void leftovers(doc).catch(() => ({ tasks: [], events: [] })).then((l) => { if (on) setLeft(l) })
    return () => { on = false }
  }, [doc])
  const flip = (id: string) => setKeep((k) => { const n = new Set(k); if (!n.delete(id)) n.add(id); return n })
  const go = async () => {
    if (!left) return
    setBusy(true)
    const tasks = left.tasks.filter((t) => !keep.has(t.id)).map((t) => t.id)
    const events = left.events.filter((e) => !keep.has(e.id)).map((e) => e.id)
    try {
      const r = await removeDoc(doc, { tasks, events })
      onDone(`${removedLine(tasks.length, events.length - r.refused.length)}${r.refused.length ? `. ${r.refused.length} à retirer toi-même du Calendrier` : ''}`, r.undo)
    } finally { setBusy(false) }
  }
  const row = (id: string, title: string, sub?: string) => (
    <label key={id} className="flex items-center gap-3 px-3.5 py-2.5">
      <span className="min-w-0 flex-1 text-[15px]">{title}{sub && <span className="num block text-[13px] text-ink-3">{sub}</span>}</span>
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--c-accent)]" checked={!keep.has(id)} onChange={() => flip(id)} />
    </label>
  )
  const some = left && left.tasks.length + left.events.length > 0
  return (
    <Sheet open onClose={onClose} title="Supprimer ce document ?">
      <div className="space-y-3 pb-2">
        <p className="text-[14.5px] text-ink-2">« {doc.title} »{doc.trip ? `, son programme, ses notes${doc.trip.old?.length ? ' et ses anciennes versions' : ''}` : ''}. {doc.projectId ? 'Le projet reste.' : ''}</p>
        {some && <p className="text-[14.5px]">Ce qui est coché part avec lui :</p>}
        {left && left.tasks.length > 0 && <div><h3 className="kicker mb-1 px-1">Tâches</h3><div className="card divide-y divide-line">{left.tasks.map((t) => row(t.id, t.title))}</div></div>}
        {left && left.events.length > 0 && <div><h3 className="kicker mb-1 px-1">Calendrier</h3><div className="card divide-y divide-line">{left.events.map((e) => row(e.id, e.title, format(new Date(e.start), e.allDay ? 'EEE d MMM' : "EEE d MMM, H'h'mm", { locale: fr })))}</div></div>}
        <Button className="w-full !text-[#ff3b30] font-semibold" disabled={!left || busy} onClick={() => void go()}>Supprimer</Button>
        <Button className="w-full" onClick={onClose}>Garder</Button>
      </div>
    </Sheet>
  )
}
