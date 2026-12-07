import { useLiveQuery } from 'dexie-react-hooks'
import { useNav } from '../app/nav'
import { SectionTitle } from './primitives'
import { relatedTo, type RelatedItem } from '../domain/network'
import type { NodeType } from '../domain/rules/graph'
import { ItemChip } from '../features/jarvis/JarvisChat'

/**
 * « Lié à » : ce que le réseau pondéré rapproche de cet objet (tâches, notes, suivis, projets, listes),
 * liens directs (raison affichée) et indirects. Rien à régler : ça se met à jour tout seul.
 */
export function Related({ type, id, onNavigate, exclude = [] }: { type: NodeType; id: string; onNavigate?: () => void; exclude?: NodeType[] }) {
  const { push } = useNav()
  const items = useLiveQuery(() => relatedTo(type, id, 8), [type, id], [] as RelatedItem[])
  const shown = items.filter((x) => !exclude.includes(x.type)).slice(0, 6)
  if (!shown.length) return null
  return (
    <>
      <SectionTitle right={<button className="text-[13px] text-accent" onClick={() => { onNavigate?.(); push({ kind: 'network', focus: `${type}:${id}` }) }}>Réseau ›</button>}>Lié à</SectionTitle>
      <div className="space-y-1.5">
        {shown.map((x) => <ItemChip key={x.type + x.id} it={{ type: x.type, id: x.id, label: x.label, detail: x.via ?? 'lien indirect' }} onGo={() => onNavigate?.()} />)}
      </div>
    </>
  )
}
