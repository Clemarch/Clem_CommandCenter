/** Les listes thématiques (V0.29), à côté des projets : ce que chacune contient, en cartes. */
import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/schema'
import type { ListItemKind } from '../../db/types'
import { useNav } from '../../app/nav'
import { createList } from '../../domain/actions'
import { AttachmentView } from '../../ui/Attachment'
import { Button } from '../../ui/primitives'
import { KIND_ICON } from '../lists/kinds'

export function ListsPane({ adding, onAdded }: { adding: boolean; onAdded: () => void }) {
  const { push } = useNav()
  const [name, setName] = useState('')
  const lists = useLiveQuery(async () => {
    const ls = await db.lists.orderBy('order').filter((l) => !l.deletedAt).toArray()
    return Promise.all(ls.map(async (l) => {
      const items = await db.listItems.where('listId').equals(l.id).filter((i) => !i.done && !i.deletedAt).toArray()
      items.sort((a, b) => b.order - a.order)
      // V0.29 : ce que contient la liste (📍 3 · 🔗 2…), le dernier ajout et la dernière photo
      const kinds = new Map<ListItemKind, number>()
      for (const i of items) if (i.kind && i.kind !== 'item') kinds.set(i.kind, (kinds.get(i.kind) ?? 0) + 1)
      return { ...l, open: items.length, photo: items.find((i) => i.kind === 'photo' && i.attachmentId)?.attachmentId, kinds: [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 4) }
    }))
  }, [], [])
  return (
    <>
      {adding && (
        <form className="mb-3 flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (!name.trim()) return; const id = await createList(name); onAdded(); push({ kind: 'list', id }) }}>
          <input autoFocus className="field" placeholder="Nom de la liste" value={name} onChange={(e) => setName(e.target.value)} />
          <Button variant="primary" type="submit">Créer</Button>
        </form>
      )}
      <div className="grid grid-cols-2 gap-2">
        {lists.map((l) => (
          <button key={l.id} onClick={() => push({ kind: 'list', id: l.id })} className="card flex flex-col overflow-hidden p-3 text-left active:opacity-70">
            <span className="flex items-start gap-2">
              <span className="min-w-0 flex-1 text-[16px] font-semibold leading-tight tracking-tight">{l.name}</span>
              {l.photo && <AttachmentView id={l.photo} compact />}
            </span>
            <span className="num mt-1 text-[12.5px] text-ink-2">{l.open} élément{l.open > 1 ? 's' : ''}{l.kinds.length > 0 && ` · ${l.kinds.map(([k, n]) => `${KIND_ICON[k]}${n}`).join(' ')}`}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 px-1 text-[13px] text-ink-2">Une liste garde tout ce que tu veux retrouver : lieux, liens, photos, documents, notes. Jarvis y range ce que tu lui partages.</p>
    </>
  )
}
