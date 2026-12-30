/**
 * V0.45 : « même tâche, dite autrement » : deux tâches notées à peu d'écart qui veulent dire la même chose.
 * Jarvis les repère (Haiku, une fois par paire) et propose de les fusionner. Rien n'est fusionné sans toi.
 */
import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { useToast } from '../../ui/Toast'
import { Button } from '../../ui/primitives'
import { checkLikelyDuplicates, likelyDuplicates, mergeDuplicate, rejectDuplicate } from '../../domain/likelyDupes'

export function DupeCard({ now }: { now: Date }) {
  const toast = useToast()
  // Revu quand une tâche est ajoutée, cochée ou supprimée (et quand un verdict change)
  const sig = useLiveQuery(async () => `${await db.tasks.count()}|${(await db.tasks.orderBy('updatedAt').last())?.updatedAt ?? ''}`, [], '')
  const verdicts = useLiveQuery(() => db.meta.get('dupeVerdicts'), [])
  const [checked, setChecked] = useState('')
  useEffect(() => {
    if (!sig || sig === checked) return
    // Laisse la tâche se poser (Jarvis peut encore la compléter) avant de juger
    const t = window.setTimeout(() => { setChecked(sig); void checkLikelyDuplicates({ now: new Date() }).catch(() => 0) }, 4000)
    return () => window.clearTimeout(t)
  }, [sig, checked])
  const pairs = useLiveQuery(() => likelyDuplicates(now), [sig, verdicts, now.getHours()], [])
  if (!pairs.length) return null
  const p = pairs[0]
  return (
    <section className="card mt-5 p-4" aria-label="Tâches en double">
      <div className="kicker !text-[12px]">MÊME TÂCHE, DITE AUTREMENT ?{pairs.length > 1 ? ` · ${pairs.length}` : ''}</div>
      <ul className="mt-2 space-y-1 text-[15px]">
        <li className="flex gap-1.5"><span className="shrink-0 text-ink-3">1</span><span className="min-w-0">{p.a.title}</span></li>
        <li className="flex gap-1.5"><span className="shrink-0 text-ink-3">2</span><span className="min-w-0">{p.b.title}</span></li>
      </ul>
      <p className="mt-1 text-[12.5px] text-ink-3">Fusionner garde la première et reprend ce que la seconde précise (date, projet, détails).</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" className="!px-3 !py-1.5 text-[13.5px]" onClick={() => void rejectDuplicate(p.a.id, p.b.id)}>Pas pareil</Button>
        <Button variant="tinted" className="!px-3 !py-1.5 text-[13.5px]" onClick={async () => {
          const r = await mergeDuplicate(p.a.id, p.b.id)
          if (r) toast.show(`Fusionnées : ${r.title}`, { undo: r.undo })
        }}>Fusionner</Button>
      </div>
    </section>
  )
}
