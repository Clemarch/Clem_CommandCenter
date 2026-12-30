import { useLiveQuery } from 'dexie-react-hooks'
import { rereadPlan, rereadState } from '../../domain/reread'
import { useNav } from '../../app/nav'
import { Button } from '../../ui/primitives'

/** V0.99 : proposé une fois, tant que la relecture n'a jamais été lancée. */
export function RereadInvite() {
  const { push } = useNav()
  const n = useLiveQuery(async () => {
    const s = await rereadState()
    if (s.on || Object.keys(s.seen).length) return 0
    const p = await rereadPlan()
    return p.items + p.texts + p.titles
  }, [], 0)
  if (!n) return null
  return (
    <section className="card mt-3 p-3" aria-label="Liens Instagram à relire">
      <p className="text-[14.5px]"><b>Liens Instagram et titres</b> : {n} à revoir</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">Des noms courts, et le prix ou la boutique quand c’est donné. Le coût s’affiche avant de lancer.</p>
      <Button variant="primary" className="mt-2 w-full !py-2 text-[14px]" onClick={() => push({ kind: 'settings', page: 'instagram' })}>Voir</Button>
    </section>
  )
}
