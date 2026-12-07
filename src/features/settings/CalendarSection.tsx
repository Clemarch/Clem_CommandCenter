import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import { SectionTitle } from '../../ui/primitives'
import { getCalendars, getTaskCal, setTaskCal, type CalInfo } from '../../domain/calendar'
import { CalendarChips } from '../calendar/EventSheet'

const GUIDE = 'https://github.com/Clemarch/Clem_CommandCenter/blob/main/docs/CALENDRIER.md'

/** Réglages › Calendrier : où vont les événements capturés. */
export function CalendarSection() {
  const cals = useLiveQuery(getCalendars, [], [] as CalInfo[])
  const meta = useLiveQuery(async () => {
    const [d, s, a] = await db.meta.bulkGet(['calDefault', 'calShared', 'calAsk'])
    return { def: d?.value as string | undefined, shared: s?.value as string | undefined, ask: a?.value === true }
  }, [], { def: undefined as string | undefined, shared: undefined as string | undefined, ask: false })
  const def = meta.def || cals.find((c) => c.isDefault)?.id
  const tasksCal = useLiveQuery(getTaskCal, [cals, meta], null)

  return (
    <>
      <SectionTitle>Calendrier</SectionTitle>
      <p className="px-1 pb-2 text-[13.5px] leading-snug text-ink-3">Un billet, une invitation ou une capture partagés au Cockpit, ou « ajoute à l’agenda… » dit à Jarvis, deviennent un événement de ton Calendrier. Choisis où il va par défaut, et lequel est partagé avec Inoushka.</p>
      <div className="card space-y-4 p-4">
        <div>
          <p className="mb-1.5 text-[14px] text-ink-2">Par défaut</p>
          <CalendarChips cals={cals} value={def} onChange={(id) => db.meta.put({ key: 'calDefault', value: id })} />
        </div>
        {cals.length > 1 && (
          <div>
            <p className="mb-1.5 text-[14px] text-ink-2">Partagé avec Inoushka</p>
            <CalendarChips cals={cals} value={meta.shared} onChange={(id) => db.meta.put({ key: 'calShared', value: id === meta.shared ? '' : id })} />
            <p className="mt-1.5 text-[12.5px] text-ink-3">Utilisé quand la phrase ou le contenu parle d’Inoushka, de « nous » ou du calendrier partagé. Touche-le encore pour n’en choisir aucun.</p>
          </div>
        )}
        <label className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-ink-2">Me demander avant d’ajouter</span>
          <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={meta.ask} onChange={(e) => db.meta.put({ key: 'calAsk', value: e.target.checked })} />
        </label>
        <p className="text-[12.5px] text-ink-3">Désactivé : l’événement part tout de suite, et l’accueil le montre avec Annuler et le choix du calendrier. Activé : il attend ton « Ajouter » sur l’accueil. Quand l’IA n’est pas sûre, elle te demande toujours.</p>
        <p className="text-[12.5px] text-ink-3">Chaque compte (iCloud, Gmail…) a ses calendriers : un calendrier Gmail porte souvent ton adresse comme nom. Pour en voir un ici, il doit être modifiable dans l’app Calendrier.</p>
        {tasksCal && (
          <div className="space-y-2 border-t border-line pt-3">
            <label className="flex items-center justify-between gap-3">
              <span className="text-[14px] font-semibold">Mettre mes tâches à heure fixe dans le Calendrier</span>
              <input type="checkbox" className="h-5 w-5 accent-[var(--c-accent)]" checked={tasksCal.on} onChange={(e) => void setTaskCal({ on: e.target.checked })} />
            </label>
            {tasksCal.on && (
              <>
                <p className="text-[12.5px] text-ink-3">Chaque tâche avec une heure devient un vrai événement, qui s’ouvre comme les autres. Il suit la tâche (reportée, renommée, supprimée) et part si tu la coches avant l’heure.</p>
                <CalendarChips cals={cals} value={tasksCal.calendar?.id} onChange={(id) => void setTaskCal({ calendarId: id })} />
                <div className="flex items-center gap-2">
                  <span className="text-[14px] text-ink-2">Durée</span>
                  {[30, 60, 90].map((m) => (
                    <button key={m} aria-pressed={tasksCal.minutes === m} onClick={() => void setTaskCal({ minutes: m })} className={`tap rounded-lg px-3 py-1.5 text-[13.5px] num ${tasksCal.minutes === m ? 'bg-accent font-semibold text-accent-ink' : 'bg-bg-3'}`}>{m === 60 ? '1 h' : m === 90 ? '1 h 30' : '30 min'}</button>
                  ))}
                </div>
                <p className="text-[12.5px] text-ink-3">Les pastilles grises du Calendrier sont tes Rappels (ils gardent les notifications). Pour ne voir que les événements : app Calendrier › Calendriers › décoche « Rappels planifiés ».</p>
              </>
            )}
          </div>
        )}
        <a className="block text-[13.5px] font-semibold text-accent" href={GUIDE} target="_blank" rel="noreferrer">Mode d’emploi →</a>
      </div>
    </>
  )
}
