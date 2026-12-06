import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/schema'
import type { LinkTargetType, Note } from '../db/types'
import { useNav } from '../app/nav'
import { SectionTitle } from './primitives'

/** « Notes liées » : notes que l'auto-liaison a rattachées à cet objet. */
export function RelatedNotes({ type, id, onNavigate }: { type: LinkTargetType; id: string; onNavigate?: () => void }) {
  const { push } = useNav()
  const notes = useLiveQuery(async () => {
    const links = await db.noteLinks.where('[toType+toId]').equals([type, id]).toArray()
    const out: Note[] = []
    for (const l of links) {
      const n = await db.notes.get(l.fromId)
      if (n && !n.deletedAt && !out.some((x) => x.id === n.id)) out.push(n)
    }
    return out
  }, [type, id], [] as Note[])
  if (notes.length === 0) return null
  return (
    <>
      <SectionTitle count={notes.length}>Notes liées</SectionTitle>
      <div className="flex flex-wrap gap-2">
        {notes.map((n) => (
          <button key={n.id} onClick={() => { onNavigate?.(); push({ kind: 'note', id: n.id }) }} className="rounded-full border border-line bg-bg-2 px-3 py-1.5 text-[13.5px]">
            {n.title || n.body.slice(0, 40)}
          </button>
        ))}
      </div>
    </>
  )
}
