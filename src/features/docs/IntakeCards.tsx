/**
 * Le suivi des fichiers qui arrivent (V0.71), en tête des Documents : où en est chacun, et pourquoi il bloque. Pas de
 * notification : on voit seulement ici qu'un document n'a pas fini d'être rangé.
 */
import { useLiveQuery } from 'dexie-react-hooks'
import { useNow } from '../../app/lifecycle'
import { useNav } from '../../app/nav'
import { dismissIntake, getIntake, retryIntake, type IntakeItem } from '../../domain/intake'

const FROM = { share: 'Partagé', mail: 'E-mail', app: 'Ajouté ici' } as const
const RECENT = 10 * 60_000

function progress(x: IntakeItem): { pct: number; label: string } {
  if (x.step === 'received') return { pct: 5, label: 'Reçu, en attente' }
  if (x.step === 'download') return { pct: 10 + Math.round(60 * (x.part ?? 0)), label: 'Copie sur l’iPhone' }
  if (x.step === 'read') return { pct: 80, label: 'Lecture et rangement' }
  return { pct: 100, label: x.said ?? 'Rangé' }
}

export function IntakeCards() {
  const now = useNow()
  const { push } = useNav()
  const all = useLiveQuery(() => getIntake(), [], [])
  const shown = all.filter((x) => x.step !== 'done' || now.getTime() - Date.parse(x.at) < RECENT)
  if (!shown.length) return null
  return (
    <section className="card mt-3 divide-y divide-line overflow-hidden" aria-label="Documents en cours">
      {shown.map((x) => {
        const p = progress(x)
        const failed = x.step === 'error'
        return (
          <div key={x.id} className="px-3.5 py-2.5">
            <div className="flex items-baseline gap-2">
              <span className="min-w-0 flex-1 wrap-anywhere text-[15px] font-semibold">{x.name}</span>
              <span className="shrink-0 text-[12.5px] text-ink-3">{FROM[x.from]}</span>
            </div>
            {failed ? (
              <>
                <p className="mt-0.5 text-[13.5px] text-imp">{x.error}{x.next ? '. Nouvel essai automatique bientôt.' : ''}</p>
                <div className="flex gap-4">
                  {x.from !== 'app' && <button className="tap text-[14px] font-semibold text-accent" onClick={() => void retryIntake(x.id)}>Réessayer</button>}
                  <button className="tap text-[14px] text-ink-3" onClick={() => void dismissIntake(x.id)}>Masquer</button>
                </div>
              </>
            ) : (
              <>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-bg-3" role="progressbar" aria-label={x.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct} aria-valuetext={p.label}>
                  <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${p.pct}%` }} />
                </div>
                {x.step === 'done' && x.docId
                  ? <button className="tap text-left text-[13.5px] text-accent" onClick={() => push({ kind: 'doc', id: x.docId! })}>{p.label} ›</button>
                  : <p className="mt-1 text-[13px] text-ink-3">{p.label}</p>}
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}
