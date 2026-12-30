import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { format, isToday, isYesterday } from 'date-fns'
import { fr } from 'date-fns/locale'
import { getSyncConfig } from '../../bridge/mailbox'
import { db } from '../../db/schema'
import { rateWork, unmuteWork, type WorkEntry, type WorkLog } from '../../domain/jarvis/workfile'
import { Empty, SectionTitle } from '../../ui/primitives'
import { useToast } from '../../ui/Toast'

const when = (iso: string) => { const d = new Date(iso); return `${isToday(d) ? 'aujourd’hui' : isYesterday(d) ? 'hier' : format(d, 'EEE d MMM', { locale: fr })} à ${format(d, "H'h'mm").replace(/h00$/, 'h')}` }
const cost = (usd: number) => (usd <= 0 ? 'gratuit' : usd < 0.01 ? 'moins d’un centime' : `${usd.toFixed(2).replace('.', ',')} $`)
const KIND: Record<string, string> = { morning: 'le message du matin', evening: 'le message du soir', mail: 'les e-mails de changement', reply: 'les réponses attendues', weather: 'la météo' }
const FIRST = 3

/** V0.79 : ce que Jarvis a fait app fermée, pourquoi, combien ça a coûté, et si c'était utile. */
export function ClosedWork() {
  const toast = useToast()
  const [all, setAll] = useState(false)
  const data = useLiveQuery(async () => {
    const r = await db.meta.bulkGet(['workLog', 'workOff', 'syncUrl'])
    return { log: r[0]?.value as WorkLog | null | undefined, off: r[1]?.value === true, synced: Boolean(r[2]?.value) }
  }, [])
  if (!data?.synced) return null
  const list = data.log?.log ?? []
  const rated = list.filter((e) => e.useful !== null)
  const spent = list.reduce((a, e) => a + e.usd, 0)
  const rate = (e: WorkEntry, useful: boolean) => void getSyncConfig().then((cfg) => rateWork(e.id, e.useful === useful ? null : useful, cfg)).then((ok) => { if (!ok) toast.show('Ton avis n’a pas pu partir : réessaie avec du réseau') })
  return (
    <>
      <SectionTitle>App fermée</SectionTitle>
      {data.off ? <Empty>Coupé dans Réglages › Jarvis.</Empty> : !list.length ? <Empty>Jarvis passera ce matin et ce soir, puis dira ici ce qu’il a fait.</Empty> : (
        <section aria-label="Fait app fermée" className="card divide-y divide-line px-4">
          {(all ? list : list.slice(0, FIRST)).map((e) => (
            <article key={e.id} className="py-3">
              <p className="text-[15px] leading-snug font-semibold">{e.title}</p>
              <p className="mt-0.5 whitespace-pre-line text-[14.5px] leading-snug [overflow-wrap:anywhere]">{e.text}</p>
              <p className="mt-1 text-[13px] text-ink-3">{e.why} {when(e.at)[0].toUpperCase()}{when(e.at).slice(1)}, {cost(e.usd)}{e.sent || e.kind === 'share' ? '' : ', sans message'}.</p>
              {e.sent && (
                <div className="mt-2 flex gap-2" role="group" aria-label={`Ton avis sur « ${e.title} »`}>
                  {([[true, 'Utile'], [false, 'Pas utile']] as const).map(([v, label]) => (
                    <button key={label} aria-pressed={e.useful === v} onClick={() => rate(e, v)} className={`min-h-[36px] rounded-full px-3.5 text-[14px] font-semibold ${e.useful === v ? 'bg-accent text-accent-ink' : 'bg-accent/15 text-accent'}`}>{label}</button>
                  ))}
                </div>
              )}
            </article>
          ))}
          {list.length > FIRST && <button className="min-h-[44px] w-full text-left text-[14px] font-semibold text-accent" onClick={() => setAll(!all)}>{all ? 'Réduire' : `Tout voir (${list.length})`}</button>}
        </section>
      )}
      {!data.off && data.log?.muted.map((k) => (
        <p key={k} className="mt-2 flex items-center gap-3 px-1 text-[13.5px] text-ink-2"><span className="flex-1">Trois « Pas utile » : je n’écris plus pour {KIND[k] ?? k}.</span>
          <button className="min-h-[36px] font-semibold text-accent" onClick={() => void getSyncConfig().then((cfg) => unmuteWork(k, cfg))}>Reprendre</button></p>
      ))}
      {!data.off && list.length > 0 && <p className="mt-2 px-1 text-[12.5px] text-ink-3">14 derniers jours : {cost(spent)}{rated.length ? `, ${rated.filter((e) => e.useful).length} utile${rated.filter((e) => e.useful).length > 1 ? 's' : ''} sur ${rated.length} jugé${rated.length > 1 ? 's' : ''}` : ''}.</p>}
    </>
  )
}
