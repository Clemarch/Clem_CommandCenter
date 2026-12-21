/** V0.49 : une réunion vient de finir : « Dicter le compte rendu » ouvre Jarvis avec la phrase commencée. */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { setMeta } from '../../domain/actions'
import { debriefKey, debriefPrefix, toDebrief } from '../../domain/debrief'
import type { CalEvent } from '../../domain/rules/dashboard'
import { openJarvis } from '../jarvis/JarvisChat'
import { Button } from '../../ui/primitives'

export const DEBRIEF_DONE = 'debriefDone'

export async function markDebriefed(e: Pick<CalEvent, 'id' | 'start'>): Promise<void> {
  const done = ((await db.meta.get(DEBRIEF_DONE))?.value as string[] | undefined) ?? []
  await setMeta(DEBRIEF_DONE, [debriefKey(e), ...done.filter((k) => k !== debriefKey(e))].slice(0, 200))
}

export function DebriefCard({ events, now }: { events: CalEvent[]; now: Date }) {
  const done = useLiveQuery(async () => ((await db.meta.get(DEBRIEF_DONE))?.value as string[] | undefined) ?? [], [], [] as string[])
  const ev = toDebrief(events, now, done)[0]
  if (!ev) return null
  const end = new Date(ev.end)
  return (
    <section className="card mt-5 p-4" aria-label="Compte rendu">
      <div className="kicker !text-[12px]">TERMINÉ À {end.getHours()}H{String(end.getMinutes()).padStart(2, '0').replace(/^00$/, '')} · COMPTE RENDU</div>
      <div className="mt-1 text-[18px] leading-tight font-semibold">{ev.title}</div>
      <p className="mt-1 text-[13px] leading-snug text-ink-3">Dicte en vrac au micro du clavier : décisions, ce que tu dois faire, ce que les autres doivent te rendre. Jarvis en fait une note, tes tâches et les relances.</p>
      <div className="mt-3 grid grid-cols-[1fr_auto] gap-1.5">
        <Button variant="primary" className="!py-2" onClick={() => { void markDebriefed(ev); openJarvis({ keyboard: true, prefill: debriefPrefix(ev) }) }}>🎙 Dicter le compte rendu</Button>
        <Button variant="ghost" className="!py-2" onClick={() => void markDebriefed(ev)}>Pas besoin</Button>
      </div>
    </section>
  )
}
