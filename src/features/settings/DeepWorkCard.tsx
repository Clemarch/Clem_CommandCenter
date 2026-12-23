/** Réglage du Deep Work (V0.22) : plages de concentration que le plan du jour réserve au travail de fond. */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { DEEP_DEFAULT, setDeepWork, type DeepWork } from '../../domain/jarvis/deepwork'
import { Toggle } from './SettingsUi'

const DAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

export function DeepWorkCard() {
  const conf = useLiveQuery(async () => ({ ...DEEP_DEFAULT, ...(((await db.meta.get('deepWork'))?.value as Partial<DeepWork> | undefined) ?? {}) }), [], DEEP_DEFAULT)
  const set = (p: Partial<DeepWork>) => void setDeepWork(p)
  return (
    <div className="space-y-2.5">
      <Toggle label="Plages de deep work" hint="Réservées au travail important et long." checked={conf.on} onChange={(v) => set({ on: v })} />
      {conf.on && (
        <>
          <div className="flex items-center gap-2">
            <span className="w-10 shrink-0 text-[14px] text-ink-2">De</span>
            <input type="time" className="field num min-w-0 flex-1 !px-2 !py-2" value={conf.start} onChange={(e) => e.target.value && set({ start: e.target.value })} aria-label="Début" />
            <span className="shrink-0 text-[14px] text-ink-2">à</span>
            <input type="time" className="field num min-w-0 flex-1 !px-2 !py-2" value={conf.end} onChange={(e) => e.target.value && set({ end: e.target.value })} aria-label="Fin" />
          </div>
          <div className="flex gap-1.5" role="group" aria-label="Jours">
            {DAYS.map((d, i) => {
              const n = i + 1
              const on = conf.days.includes(n)
              return <button key={n} type="button" aria-pressed={on} onClick={() => set({ days: on ? conf.days.filter((x) => x !== n) : [...conf.days, n].sort() })} className={`h-9 flex-1 rounded-lg text-[14px] font-semibold ${on ? 'bg-accent text-white' : 'bg-bg-3 text-ink-2'}`}>{d}</button>
            })}
          </div>
          <Toggle label="Les bloquer aussi dans le Calendrier" checked={Boolean(conf.toCalendar)} onChange={(v) => set({ toCalendar: v })} />
        </>
      )}
    </div>
  )
}
