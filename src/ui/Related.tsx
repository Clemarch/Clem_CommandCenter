import { useLiveQuery } from 'dexie-react-hooks'
import { useNav } from '../app/nav'
import { relatedTo, type RelatedItem } from '../domain/network'
import type { NodeType } from '../domain/rules/graph'
import { ItemChip } from '../features/jarvis/JarvisChat'

/**
 * « Lié à » : ce que le réseau pondéré rapproche de cet objet (tâches, notes, suivis, projets, listes),
 * liens directs (raison affichée) et indirects. Rien à régler : ça se met à jour tout seul.
 */
export function Related({ type, id, onNavigate, exclude = [], own }: { type: NodeType; id: string; onNavigate?: () => void; exclude?: NodeType[]; /** Ce que l'écran montre déjà : on ne garde alors que les autres liens directs. */ own?: Set<string> }) {
  const { push } = useNav()
  const items = useLiveQuery(() => relatedTo(type, id, own ? 8 + own.size : 8), [type, id, own?.size], [] as RelatedItem[])
  const shown = items.filter((x) => !exclude.includes(x.type) && (!own || (!!x.via && !own.has(x.id)))).slice(0, 6)
  if (!shown.length) return null
  return (
    <>
      <div className="mt-4 mb-1.5 flex items-baseline justify-between px-1">
        <span className="kicker">Lié à</span>
        <button className="text-[13px] text-accent" onClick={() => { onNavigate?.(); push({ kind: 'network', focus: `${type}:${id}` }) }}>Réseau ›</button>
      </div>
      <div className="space-y-1.5">
        {shown.map((x) => <ItemChip key={x.type + x.id} it={{ type: x.type, id: x.id, label: x.label, detail: x.via ?? 'lien indirect' }} onGo={() => onNavigate?.()} />)}
      </div>
    </>
  )
}
