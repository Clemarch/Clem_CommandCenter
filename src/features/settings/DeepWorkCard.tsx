/** Réglage du Deep Work (V0.22) : plages de concentration que le plan du jour réserve au travail de fond. */
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { DEEP_DEFAULT, describeDeep, setDeepWork, type DeepWork } from '../../domain/jarvis/deepwork'

const DAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

export function DeepWorkCard() {
  const conf = useLiveQuery(async () => ({ ...DEEP_DEFAULT, ...(((await db.meta.get('deepWork'))?.value as Partial<DeepWork> | undefined) ?? {}) }), [], DEEP_DEFAULT)
  const set = (p: Partial<DeepWork>) => void setDeepWork(p)
  return (
    <div className="space-y-2.5">
      <label className="flex items-center justify-between gap-3">
        <span className="text-[15px]">Protéger des plages de deep work</span>
        <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={conf.on} onChange={(e) => set({ on: e.target.checked })} />
      </label>
      {conf.on && (
        <>
          <div className="flex items-center gap-2">
            <span className="w-10 shrink-0 text-[14px] text-ink-2">De</span>
            <input type="time" className="field num !py-2" value={conf.start} onChange={(e) => e.target.value && set({ start: e.target.value })} aria-label="Début" />
            <span className="shrink-0 text-[14px] text-ink-2">à</span>
            <input type="time" className="field num !py-2" value={conf.end} onChange={(e) => e.target.value && set({ end: e.target.value })} aria-label="Fin" />
          </div>
          <div className="flex gap-1.5" role="group" aria-label="Jours">
            {DAYS.map((d, i) => {
              const n = i + 1
              const on = conf.days.includes(n)
              return <button key={n} type="button" aria-pressed={on} onClick={() => set({ days: on ? conf.days.filter((x) => x !== n) : [...conf.days, n].sort() })} className={`h-9 flex-1 rounded-lg text-[14px] font-semibold ${on ? 'bg-accent text-white' : 'bg-bg-3 text-ink-2'}`}>{d}</button>
            })}
          </div>
          <label className="flex items-center justify-between gap-3">
            <span className="text-[14px] text-ink-2">Bloquer aussi dans le Calendrier</span>
            <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={Boolean(conf.toCalendar)} onChange={(e) => set({ toCalendar: e.target.checked })} />
          </label>
        </>
      )}
      <p className="text-[12.5px] text-ink-3">{conf.on ? `${describeDeep(conf)[0].toUpperCase()}${describeDeep(conf).slice(1)}. ` : ''}Le plan du jour y met seulement le travail de fond (important et long, ou #deep) ; les petites choses vont autour. Les rendez-vous qui empiètent sont signalés dans Suivi. Tu peux aussi dire à Jarvis « protège mes matinées de 9h à 11h30 ».</p>
    </div>
  )
}
