import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { getCalendars, getTaskCal, setTaskCal, type CalInfo } from '../../domain/calendar'
import { voyageCalendar } from '../../domain/tripMirror'
import { Card, Toggle } from './SettingsUi'
import { CalendarChips } from '../calendar/EventSheet'

export const CAL_GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/CALENDRIER.md'

/** Réglages › Calendrier : où vont les événements capturés. */
export function CalendarSection() {
  const cals = useLiveQuery(getCalendars, [], [] as CalInfo[])
  const meta = useLiveQuery(async () => {
    const [d, s, a, l, w] = await db.meta.bulkGet(['calDefault', 'calShared', 'calAsk', 'lifeCalendar', 'weatherOn'])
    return { life: l?.value !== false, weather: w?.value !== false, def: d?.value as string | undefined, shared: s?.value as string | undefined, ask: a?.value === true }
  }, [], { def: undefined as string | undefined, shared: undefined as string | undefined, ask: false, life: true, weather: true })
  const def = meta.def || cals.find((c) => c.isDefault)?.id
  const tasksCal = useLiveQuery(getTaskCal, [cals, meta], null)

  return (
    <>
      <Card>
        <div>
          <p className="mb-1.5 text-[15px]">Calendrier par défaut</p>
          <CalendarChips cals={cals} value={def} onChange={(id) => db.meta.put({ key: 'calDefault', value: id })} />
        </div>
        {cals.length > 1 && (
          <div>
            <p className="mb-1.5 text-[15px]">Calendrier partagé</p>
            <CalendarChips cals={cals} value={meta.shared} onChange={(id) => db.meta.put({ key: 'calShared', value: id === meta.shared ? '' : id })} />
            <p className="mt-1.5 text-[12.5px] text-ink-3">Quand tu dis « nous », ou le prénom de ta liste « Cadeaux … ».</p>
          </div>
        )}
        <div>
          <p className="mb-1 text-[15px]">Visites et repas du voyage</p>
          <p className="text-[12.5px] text-ink-3">{voyageCalendar(cals) ? 'Ils vont dans ton calendrier « Voyage ». Tu peux le masquer dans l’app Calendrier.' : 'Crée un calendrier nommé « Voyage » dans l’app Calendrier : ils s’y rangent tout seuls, et tu peux le masquer.'}</p>
        </div>
        <Toggle label="Me demander avant d’ajouter" checked={meta.ask} onChange={(v) => void db.meta.put({ key: 'calAsk', value: v })} />
        <Toggle label="Anniversaires et échéances" hint="Tirés de « Mon contexte »." checked={meta.life} onChange={(v) => void db.meta.put({ key: 'lifeCalendar', value: v })} />
        <Toggle label="Météo sur mes sorties" hint="Seul le lieu est envoyé (Open-Meteo)." checked={meta.weather} onChange={(v) => void db.meta.put({ key: 'weatherOn', value: v })} />
      </Card>
      {tasksCal && (
        <Card>
          <Toggle label="Mes tâches à heure fixe aussi" hint="Chacune devient un événement, qui suit la tâche." checked={tasksCal.on} onChange={(v) => void setTaskCal({ on: v })} />
          {tasksCal.on && (
            <>
              {cals.length > 0 && <CalendarChips cals={cals} value={tasksCal.calendar?.id} onChange={(id) => void setTaskCal({ calendarId: id })} />}
              <div className="flex items-center gap-2">
                <span className="flex-1 text-[15px]">Durée</span>
                {[30, 60, 90].map((m) => (
                  <button key={m} aria-pressed={tasksCal.minutes === m} onClick={() => void setTaskCal({ minutes: m })} className={`tap rounded-lg px-3 py-1.5 text-[13.5px] num ${tasksCal.minutes === m ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-3'}`}>{m === 60 ? '1 h' : m === 90 ? '1 h 30' : '30 min'}</button>
                ))}
              </div>
            </>
          )}
        </Card>
      )}
    </>
  )
}
